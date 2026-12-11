package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
)

type metaChannelRow struct {
	Platform    string `db:"platform"`
	BrandSlug   string `db:"brand_slug"`
	ChannelID   string `db:"channel_id"`
	AccessToken string `db:"channel_access_token"`
}

type metaGraphConversationsResp struct {
	Data []struct {
		ID          string `json:"id"`
		UpdatedTime string `json:"updated_time"`
		Senders     struct {
			Data []struct {
				ID       string `json:"id"`
				Name     string `json:"name"`
				Username string `json:"username"`
			} `json:"data"`
		} `json:"senders"`
		Messages struct {
			Data []metaGraphMessage `json:"data"`
		} `json:"messages"`
	} `json:"data"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type metaGraphMessage struct {
	ID          string `json:"id"`
	Message     string `json:"message"`
	Sticker     string `json:"sticker"`
	CreatedTime string `json:"created_time"`
	From        *struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"from"`
	Attachments *struct {
		Data []struct {
			MimeType  string `json:"mime_type"`
			Name      string `json:"name"`
			FileURL   string `json:"file_url"`
			ImageData *struct {
				URL string `json:"url"`
			} `json:"image_data"`
			VideoData *struct {
				URL string `json:"url"`
			} `json:"video_data"`
		} `json:"data"`
	} `json:"attachments"`
}

// StartMetaFallbackSync periodically checks Meta Graph API for any customer messages
// that Meta's webhook failed to deliver (e.g. Meta AI handover or transient webhook drops).
func (s *ChatNotificationService) StartMetaFallbackSync(ctx context.Context) {
	if s.db == nil {
		return
	}
	go func() {
		select {
		case <-time.After(15 * time.Second):
		case <-ctx.Done():
			return
		}
		s.runMetaFallbackSyncOnce(ctx, true)

		ticker := time.NewTicker(3 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				s.runMetaFallbackSyncOnce(ctx, false)
			case <-ctx.Done():
				return
			}
		}
	}()
	log.Println("[MetaFallbackSync] Background fallback sync started (every 3m)")
}

func (s *ChatNotificationService) runMetaFallbackSyncOnce(parentCtx context.Context, verbose bool) {
	ctx, cancel := context.WithTimeout(parentCtx, 45*time.Second)
	defer cancel()

	var channels []metaChannelRow
	err := s.db.SelectContext(ctx, &channels, `
		SELECT LOWER(platform) AS platform,
		       LOWER(brand_slug) AS brand_slug,
		       COALESCE(channel_id, '') AS channel_id,
		       COALESCE(channel_access_token, '') AS channel_access_token
		FROM chat_channels
		WHERE LOWER(platform) IN ('facebook', 'instagram')
		  AND COALESCE(channel_id, '') <> ''
		  AND COALESCE(channel_access_token, '') <> ''
	`)
	if err != nil {
		log.Printf("[MetaFallbackSync] failed to load channels: %v", err)
		return
	}

	httpClient := &http.Client{Timeout: 10 * time.Second}
	cutoff := time.Now().Add(-48 * time.Hour)
	totalRecovered := 0

	for _, ch := range channels {
		totalRecovered += s.syncSingleMetaChannel(ctx, httpClient, ch, cutoff)
	}
	if verbose || totalRecovered > 0 {
		log.Printf("[MetaFallbackSync] Sync cycle done: checked %d channel(s), recovered %d message(s)", len(channels), totalRecovered)
	}
}

func (s *ChatNotificationService) syncSingleMetaChannel(
	ctx context.Context,
	httpClient *http.Client,
	ch metaChannelRow,
	cutoff time.Time,
) int {
	platParam := ""
	if ch.Platform == "instagram" {
		platParam = "&platform=instagram"
	}
	endpoint := fmt.Sprintf(
		"https://graph.facebook.com/v21.0/%s/conversations?limit=10%s&fields=id,updated_time,senders,messages.limit(5){id,message,sticker,from,created_time,attachments}&access_token=%s",
		url.PathEscape(ch.ChannelID),
		platParam,
		url.QueryEscape(strings.TrimSpace(ch.AccessToken)),
	)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return 0
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		log.Printf("[MetaFallbackSync] HTTP error for %s/%s: %v", ch.Platform, ch.BrandSlug, err)
		return 0
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if ch.Platform == "facebook" {
			log.Printf("[MetaFallbackSync] Graph HTTP %d for %s/%s: %s", resp.StatusCode, ch.Platform, ch.BrandSlug, string(body))
		}
		return 0
	}

	var parsed metaGraphConversationsResp
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Error != nil {
		if parsed.Error != nil && ch.Platform == "facebook" {
			log.Printf("[MetaFallbackSync] Graph error for %s/%s: %s", ch.Platform, ch.BrandSlug, parsed.Error.Message)
		}
		return 0
	}

	channelRecovered := 0

	for _, thread := range parsed.Data {
		var custID, custName string
		for _, snd := range thread.Senders.Data {
			if snd.ID != "" && snd.ID != ch.ChannelID {
				custID = snd.ID
				custName = strings.TrimSpace(snd.Name)
				if custName == "" && strings.TrimSpace(snd.Username) != "" {
					custName = "@" + strings.TrimSpace(snd.Username)
				}
				break
			}
		}
		if custID == "" {
			continue
		}
		if custName == "" {
			if ch.Platform == "instagram" {
				custName = "ลูกค้า Instagram"
			} else {
				custName = "ลูกค้า Facebook"
			}
		}

		// Collect recent customer messages in chronological order
		var custMsgs []metaGraphMessage
		for i := len(thread.Messages.Data) - 1; i >= 0; i-- {
			m := thread.Messages.Data[i]
			if m.From == nil || m.From.ID != custID {
				continue
			}
			t, err := parseMetaTime(m.CreatedTime)
			if err != nil || t.Before(cutoff) {
				continue
			}
			hasAtt := m.Attachments != nil && len(m.Attachments.Data) > 0
			if strings.TrimSpace(m.Message) == "" && strings.TrimSpace(m.Sticker) == "" && !hasAtt {
				continue
			}
			custMsgs = append(custMsgs, m)
		}
		if len(custMsgs) == 0 {
			continue
		}

		var convID uuid.UUID
		var existingLastAt sql.NullTime
		var existingUnread int
		err = s.db.QueryRowContext(ctx, `
			SELECT id, last_message_at, COALESCE(unread_count, 0)
			FROM chat_conversations
			WHERE LOWER(platform) = $1 AND platform_user_id = $2
			LIMIT 1
		`, ch.Platform, custID).Scan(&convID, &existingLastAt, &existingUnread)

		convExists := err == nil
		if err != nil && err != sql.ErrNoRows {
			continue
		}

		insertedCount := 0
		var newestPreview string
		var newestTime time.Time

		for _, m := range custMsgs {
			msgTime, err := parseMetaTime(m.CreatedTime)
			if err != nil {
				continue
			}

			msgType, mediaURL, msgContent := extractMetaGraphMessage(m)

			if convExists {
				var dupCount int
				_ = s.db.QueryRowContext(ctx, `
					SELECT COUNT(1)
					FROM chat_messages
					WHERE conversation_id = $1
					  AND (
					    metadata->>'external_message_id' = $2
					    OR (
					      COALESCE(metadata->>'external_message_id', '') = ''
					      AND sender_type = 'customer'
					      AND content = $4
					      AND ABS(EXTRACT(EPOCH FROM (created_at - $3::timestamptz))) < 15
					    )
					  )
				`, convID, m.ID, msgTime.UTC(), msgContent).Scan(&dupCount)
				if dupCount > 0 {
					continue
				}
			}

			if !convExists {
				newID := uuid.New()
				metaJSON, _ := json.Marshal(map[string]interface{}{
					"last_sender_type":  "customer",
					"synced_from_graph": true,
				})
				err = s.db.QueryRowContext(ctx, `
					INSERT INTO chat_conversations (
						id, platform, platform_user_id, customer_name, brand,
						last_message, last_message_at, unread_count, status, metadata
					) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'active', $8)
					RETURNING id
				`, newID, ch.Platform, custID, custName, ch.BrandSlug, msgContent, msgTime.UTC(), metaJSON).Scan(&convID)
				if err != nil {
					log.Printf("[MetaFallbackSync] insert conv failed for %s (%s/%s): %v", custName, ch.Platform, ch.BrandSlug, err)
					break
				}
				convExists = true
			}

			msgMetaJSON, _ := json.Marshal(map[string]interface{}{
				"external_message_id": m.ID,
				"synced_from_graph":   true,
			})
			var mediaParam interface{}
			if mediaURL != "" {
				mediaParam = mediaURL
			}
			_, insErr := s.db.ExecContext(ctx, `
				INSERT INTO chat_messages (
					conversation_id, sender_type, sender_name, message_type,
					media_url, content, status, created_at, metadata
				) VALUES ($1, 'customer', $2, $3, $4, $5, 'sent', $6, $7)
			`, convID, custName, msgType, mediaParam, msgContent, msgTime.UTC(), msgMetaJSON)
			if insErr != nil {
				log.Printf("[MetaFallbackSync] insert msg failed for %s (%s/%s): %v", custName, ch.Platform, ch.BrandSlug, insErr)
			} else {
				insertedCount++
				newestPreview = msgContent
				if msgTime.After(newestTime) {
					newestTime = msgTime
				}
			}
		}

		if insertedCount > 0 && convExists {
			channelRecovered += insertedCount
			if !existingLastAt.Valid || newestTime.After(existingLastAt.Time) {
				if _, updErr := s.db.ExecContext(ctx, `
					UPDATE chat_conversations
					SET last_message = $1,
					    last_message_at = $2,
					    unread_count = COALESCE(unread_count, 0) + $3,
					    status = 'active',
					    customer_name = CASE WHEN COALESCE(customer_name, '') IN ('', 'ลูกค้า Facebook', 'ลูกค้า Instagram') THEN $4 ELSE customer_name END
					WHERE id = $5
				`, newestPreview, newestTime.UTC(), insertedCount, custName, convID); updErr != nil {
					log.Printf("[MetaFallbackSync] update conv failed for %s: %v", custName, updErr)
				}
			}
			log.Printf("[MetaFallbackSync] Recovered %d missed message(s) for %s (%s/%s)", insertedCount, custName, ch.Platform, ch.BrandSlug)
		}
	}
	return channelRecovered
}

func parseMetaTime(raw string) (time.Time, error) {
	if t, err := time.Parse("2006-01-02T15:04:05-0700", raw); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339, raw)
}

func extractMetaGraphMessage(m metaGraphMessage) (msgType string, mediaURL string, content string) {
	text := strings.TrimSpace(m.Message)
	if strings.TrimSpace(m.Sticker) != "" {
		if text == "" {
			text = "📷 [สติกเกอร์]"
		}
		return "image", strings.TrimSpace(m.Sticker), text
	}
	if m.Attachments != nil && len(m.Attachments.Data) > 0 {
		att := m.Attachments.Data[0]
		mime := strings.ToLower(att.MimeType)
		if att.ImageData != nil && att.ImageData.URL != "" {
			if text == "" {
				text = "📷 [รูปภาพ]"
			}
			return "image", att.ImageData.URL, text
		}
		if att.VideoData != nil && att.VideoData.URL != "" {
			if text == "" {
				text = "🎥 [วิดีโอ]"
			}
			return "video", att.VideoData.URL, text
		}
		if strings.HasPrefix(mime, "image/") && att.FileURL != "" {
			if text == "" {
				text = "📷 [รูปภาพ]"
			}
			return "image", att.FileURL, text
		}
		if strings.HasPrefix(mime, "audio/") && att.FileURL != "" {
			return "audio", att.FileURL, "🎵 [ข้อความเสียง]"
		}
		if att.FileURL != "" {
			if text == "" {
				if att.Name != "" {
					text = "📎 [ไฟล์: " + att.Name + "]"
				} else {
					text = "📎 [ไฟล์แนบ]"
				}
			}
			return "file", att.FileURL, text
		}
	}
	if text == "" {
		text = "ข้อความใหม่"
	}
	return "text", "", text
}
