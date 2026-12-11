package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/Nattamon123/employee/backend/internal/domain"
	"github.com/Nattamon123/employee/backend/internal/repository"
	"github.com/google/uuid"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

type ChatNotifyInput struct {
	ConversationID string                 `json:"conversation_id"`
	MessageID      string                 `json:"message_id,omitempty"`
	SenderType     string                 `json:"sender_type"` // "customer", "agent", "bot"
	SenderName     string                 `json:"sender_name,omitempty"`
	Content        string                 `json:"content"`
	MessageType    string                 `json:"message_type,omitempty"` // "text", "image", "file"
	Brand          string                 `json:"brand,omitempty"`
	Platform       string                 `json:"platform,omitempty"`
	Metadata       map[string]interface{} `json:"metadata,omitempty"`
}

type ChatNotifyOutput struct {
	Success   bool     `json:"success"`
	Mode      string   `json:"mode"` // "assigned_sales", "unassigned_admins", "skipped"
	TargetIDs []string `json:"target_ids,omitempty"`
	SentCount int      `json:"sent_count"`
	Message   string   `json:"message"`
}

type conversationRow struct {
	ID           uuid.UUID       `db:"id"`
	Platform     string          `db:"platform"`
	CustomerName string          `db:"customer_name"`
	Brand        *string         `db:"brand"`
	AssignedTo   *uuid.UUID      `db:"assigned_to"`
	Metadata     json.RawMessage `db:"metadata"`
}

type userTokenRow struct {
	ID       uuid.UUID `db:"id"`
	Role     string    `db:"role"`
	FcmToken *string   `db:"fcm_token"`
}

type ChatNotificationService struct {
	db          *sqlx.DB
	firebaseSvc *FirebaseService
	notifRepo   *repository.NotificationRepo
}

func NewChatNotificationService(
	db *sqlx.DB,
	firebaseSvc *FirebaseService,
	notifRepo *repository.NotificationRepo,
) *ChatNotificationService {
	return &ChatNotificationService{
		db:          db,
		firebaseSvc: firebaseSvc,
		notifRepo:   notifRepo,
	}
}

func formatBrandTitle(brandSlug, customerName string) string {
	slug := strings.ToLower(strings.TrimSpace(brandSlug))
	brandName := ""
	switch slug {
	case "terrahome", "terra":
		brandName = "Terra Home"
	case "zenslab":
		brandName = "Zenslab"
	case "emberandash", "ember":
		brandName = "Ember & Ash"
	case "wallcraft":
		brandName = "Wallcraft"
	default:
		if slug != "" {
			brandName = strings.ToUpper(slug)
		}
	}

	name := strings.TrimSpace(customerName)
	if name == "" {
		name = "ลูกค้า"
	}

	if brandName != "" {
		return fmt.Sprintf("[%s] %s", brandName, name)
	}
	return name
}

func (s *ChatNotificationService) HandleIncomingMessage(ctx context.Context, input ChatNotifyInput) (*ChatNotifyOutput, error) {
	// 1. ถ้าผู้ส่งเป็น agent หรือ bot ไม่ต้องยิงแจ้งเตือน
	senderType := strings.ToLower(strings.TrimSpace(input.SenderType))
	if senderType == "agent" || senderType == "bot" {
		return &ChatNotifyOutput{
			Success: true,
			Mode:    "skipped",
			Message: "Skip notification for agent or bot outgoing message",
		}, nil
	}

	convIDStr := strings.TrimSpace(input.ConversationID)
	if convIDStr == "" {
		return nil, fmt.Errorf("conversation_id is required")
	}

	convUUID, err := uuid.Parse(convIDStr)
	if err != nil {
		return nil, fmt.Errorf("invalid conversation_id format: %w", err)
	}

	// 2. ดึงข้อมูลห้องแชทจากฐานข้อมูล
	var conv conversationRow
	query := `
		SELECT 
			id, 
			platform, 
			customer_name, 
			brand, 
			assigned_to, 
			COALESCE(metadata, '{}'::jsonb) as metadata
		FROM chat_conversations
		WHERE id = $1
		LIMIT 1
	`
	if err := s.db.GetContext(ctx, &conv, query, convUUID); err != nil {
		if err == sql.ErrNoRows {
			return nil, fmt.Errorf("conversation %s not found", convUUID)
		}
		return nil, fmt.Errorf("failed to fetch conversation: %w", err)
	}

	// หาแบรนด์ที่ถูกต้อง
	brandSlug := ""
	if conv.Brand != nil && strings.TrimSpace(*conv.Brand) != "" {
		brandSlug = *conv.Brand
	} else if input.Brand != "" {
		brandSlug = input.Brand
	}

	// 3. กำหนดหัวข้อและเนื้อหาข้อความแจ้งเตือน
	title := formatBrandTitle(brandSlug, conv.CustomerName)
	body := strings.TrimSpace(input.Content)
	if strings.ToLower(input.MessageType) == "image" && body == "" {
		body = "ส่งรูปภาพ"
	} else if strings.ToLower(input.MessageType) == "file" && body == "" {
		body = "ส่งไฟล์แนบ"
	} else if body == "" {
		body = "ส่งข้อความใหม่"
	}

	// ตัดความยาวไม่ให้ยาวเกินจอแจ้งเตือน
	runes := []rune(body)
	if len(runes) > 120 {
		body = string(runes[:120]) + "..."
	}

	// 4. คัดกรองผู้รับ (Target Users) ตามเงื่อนไขธุรกิจ
	var targetUserIDs []uuid.UUID
	mode := "assigned_sales"

	if conv.AssignedTo != nil {
		// มีเซลส์รับผิดชอบเคสนี้แล้ว -> ส่งให้เซลส์คนนี้คนเดียว
		targetUserIDs = append(targetUserIDs, *conv.AssignedTo)

		// ตรวจสอบเพิ่มเติมว่ามีกลุ่มดูแลร่วม (assigned_agent_ids) ใน metadata หรือไม่
		if len(conv.Metadata) > 0 {
			var metaMap map[string]interface{}
			if err := json.Unmarshal(conv.Metadata, &metaMap); err == nil {
				if agentIDsRaw, ok := metaMap["assigned_agent_ids"].([]interface{}); ok {
					for _, rawID := range agentIDsRaw {
						if idStr, ok := rawID.(string); ok {
							if parsedUUID, err := uuid.Parse(idStr); err == nil {
								if parsedUUID != *conv.AssignedTo {
									targetUserIDs = append(targetUserIDs, parsedUUID)
								}
							}
						}
					}
				}
			}
		}
	} else {
		// ยังไม่มีคนรับผิดชอบ (ลูกค้าใหม่ / unassigned) -> ส่งให้แอดมินและผู้จัดการทุกคน
		mode = "unassigned_admins"
	}

	var usersWithTokens []userTokenRow
	if mode == "assigned_sales" && len(targetUserIDs) > 0 {
		queryUsers := `
			SELECT id, role, fcm_token
			FROM users
			WHERE id = ANY($1) AND status = 'active'
		`
		if err := s.db.SelectContext(ctx, &usersWithTokens, queryUsers, pq.Array(targetUserIDs)); err != nil {
			return nil, fmt.Errorf("failed to fetch assigned users: %w", err)
		}
	} else {
		// ดึง admin, manager, owner ทั้งหมดที่ active
		queryAdmins := `
			SELECT id, role, fcm_token
			FROM users
			WHERE role IN ('admin', 'manager', 'owner') AND status = 'active'
		`
		if err := s.db.SelectContext(ctx, &usersWithTokens, queryAdmins); err != nil {
			return nil, fmt.Errorf("failed to fetch admin users: %w", err)
		}
	}

	// 5. รวบรวม FCM Token และ User IDs
	var fcmTokens []string
	var finalTargetIDs []string

	for _, u := range usersWithTokens {
		finalTargetIDs = append(finalTargetIDs, u.ID.String())
		if u.FcmToken != nil && strings.TrimSpace(*u.FcmToken) != "" {
			fcmTokens = append(fcmTokens, strings.TrimSpace(*u.FcmToken))
		}
	}

	// 6. เตรียม Data Payload สำหรับแอปมือถือ (กดแล้วเปิดไปหน้าแชทได้ทันที)
	dataPayload := map[string]string{
		"type":            "chat_message",
		"conversation_id": convUUID.String(),
		"customer_name":   conv.CustomerName,
		"brand":           brandSlug,
		"platform":        conv.Platform,
		"click_action":    "FLUTTER_NOTIFICATION_CLICK",
	}

	// 7. สั่งยิง Push Notification ผ่าน FirebaseService
	sentCount := 0
	if len(fcmTokens) > 0 && s.firebaseSvc != nil {
		count, err := s.firebaseSvc.SendMulticast(ctx, fcmTokens, title, body, dataPayload)
		if err != nil {
			log.Printf("[ChatNotify] Firebase SendMulticast error: %v", err)
		}
		sentCount = count
	}

	// 8. บันทึกประวัติลงตาราง notifications ใน Supabase แบบ async เพื่อให้ขึ้นในกระดิ่งแจ้งเตือน
	if s.notifRepo != nil && len(usersWithTokens) > 0 {
		metaJSON, _ := json.Marshal(dataPayload)
		go func(targetUsers []userTokenRow, nTitle, nBody string, nMeta json.RawMessage) {
			for _, u := range targetUsers {
				notif := &domain.Notification{
					ID:       uuid.New(),
					UserID:   u.ID,
					Title:    nTitle,
					Body:     nBody,
					Type:     "chat_message",
					Metadata: nMeta,
				}
				if err := s.notifRepo.Create(context.Background(), notif); err != nil {
					log.Printf("[ChatNotify] Failed to insert notification history for user %s: %v", u.ID, err)
				}
			}
		}(usersWithTokens, title, body, metaJSON)
	}

	log.Printf("[ChatNotify] Processed message for conv %s: mode=%s, targets=%d, fcm_sent=%d",
		convUUID, mode, len(finalTargetIDs), sentCount)

	return &ChatNotifyOutput{
		Success:   true,
		Mode:      mode,
		TargetIDs: finalTargetIDs,
		SentCount: sentCount,
		Message:   fmt.Sprintf("Dispatched to %d targets (%s)", len(finalTargetIDs), mode),
	}, nil
}

type ChatSendOutboundInput struct {
	ConversationID string `json:"conversation_id"`
	MessageID      string `json:"message_id,omitempty"`
	Content        string `json:"content"`
	MessageType    string `json:"message_type"` // "text" | "image" | "file"
	MediaURL       string `json:"media_url"`
}

type ChatSendOutboundOutput struct {
	Success           bool   `json:"success"`
	Platform          string `json:"platform"`
	Brand             string `json:"brand"`
	Message           string `json:"message"`
	ExternalMessageID string `json:"external_message_id,omitempty"`
}

func (s *ChatNotificationService) updateOutboundMessageDelivery(ctx context.Context, messageID string, status string, extraMeta map[string]interface{}) {
	msgUUID, err := uuid.Parse(strings.TrimSpace(messageID))
	if err != nil {
		return
	}
	metaBytes, err := json.Marshal(extraMeta)
	if err != nil {
		metaBytes = []byte("{}")
	}
	_, execErr := s.db.ExecContext(ctx, `
		UPDATE chat_messages
		SET status = CASE WHEN status = 'delivered' AND $2 = 'sent' THEN 'delivered' ELSE $2 END,
		    metadata = COALESCE(metadata, '{}'::jsonb) || $3::jsonb
		WHERE id = $1
	`, msgUUID, status, string(metaBytes))
	if execErr != nil {
		log.Printf("[ChatSendOutbound] Failed to update chat_messages %s status=%s: %v", msgUUID, status, execErr)
	}
}

// SendOutboundMessage ส่งข้อความตอบกลับลูกค้าไปยัง LINE หรือ Facebook/Instagram โดยตรงผ่าน chat_channels
func (s *ChatNotificationService) SendOutboundMessage(ctx context.Context, input ChatSendOutboundInput) (*ChatSendOutboundOutput, error) {
	convUUID, err := uuid.Parse(strings.TrimSpace(input.ConversationID))
	if err != nil {
		return nil, fmt.Errorf("invalid conversation_id: %w", err)
	}

	content := strings.TrimSpace(input.Content)
	msgType := strings.ToLower(strings.TrimSpace(input.MessageType))
	if msgType == "" {
		msgType = "text"
	}
	mediaURL := strings.TrimSpace(input.MediaURL)
	if strings.HasPrefix(mediaURL, "r2://") {
		publicBase := strings.TrimRight(strings.TrimSpace(os.Getenv("R2_PUBLIC_URL")), "/")
		if publicBase == "" {
			publicBase = "https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev"
		}
		mediaURL = publicBase + "/" + strings.TrimPrefix(mediaURL, "r2://")
	}

	if content == "" && mediaURL == "" {
		return nil, fmt.Errorf("content or media_url is required")
	}

	var platform, platformUserID, brand string
	err = s.db.QueryRowContext(ctx, `
		SELECT LOWER(platform), platform_user_id, LOWER(COALESCE(brand, 'terrahome'))
		FROM chat_conversations
		WHERE id = $1
	`, convUUID).Scan(&platform, &platformUserID, &brand)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("conversation not found")
	}
	if err != nil {
		return nil, fmt.Errorf("failed to query conversation: %w", err)
	}

	if strings.TrimSpace(platformUserID) == "" {
		return nil, fmt.Errorf("conversation has no platform_user_id")
	}

	var channelID, accessToken, brandName, brandLogo string
	err = s.db.QueryRowContext(ctx, `
		SELECT COALESCE(channel_id, ''), COALESCE(channel_access_token, ''),
		       COALESCE(brand_name, ''), COALESCE(brand_logo, '')
		FROM chat_channels
		WHERE LOWER(platform) = $1 AND LOWER(brand_slug) = $2
		ORDER BY is_active DESC, updated_at DESC
		LIMIT 1
	`, platform, brand).Scan(&channelID, &accessToken, &brandName, &brandLogo)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("ไม่พบการตั้งค่า Channel สำหรับ %s (%s) ใน chat_channels", platform, brand)
	}
	if err != nil {
		return nil, fmt.Errorf("failed to query chat_channels: %w", err)
	}

	accessToken = strings.TrimSpace(accessToken)
	if accessToken == "" {
		return nil, fmt.Errorf("ยังไม่ได้ตั้งค่า Channel Access Token สำหรับ %s (%s)", platform, brand)
	}

	var endpoint string
	var payloadBytes []byte
	var authHeader string

	switch platform {
	case "line":
		endpoint = "https://api.line.me/v2/bot/message/push"
		authHeader = "Bearer " + accessToken
		var lineMessages []map[string]interface{}
		if msgType == "image" && mediaURL != "" {
			lineMessages = append(lineMessages, map[string]interface{}{
				"type":               "image",
				"originalContentUrl": mediaURL,
				"previewImageUrl":    mediaURL,
			})
			if content != "" && content != "📷 [รูปภาพ]" && !strings.HasPrefix(content, "📷") {
				lineMessages = append(lineMessages, map[string]interface{}{
					"type": "text",
					"text": content,
				})
			}
		} else if msgType == "file" && mediaURL != "" {
			fileLabel := strings.TrimSpace(content)
			fileLabel = strings.TrimPrefix(fileLabel, "📎 [ไฟล์:")
			fileLabel = strings.TrimSuffix(fileLabel, "]")
			fileLabel = strings.TrimSpace(fileLabel)
			if fileLabel == "" {
				fileLabel = "เอกสารแนบ"
			}
			altText := "📎 ส่งไฟล์: " + fileLabel
			if len([]rune(altText)) > 380 {
				altText = string([]rune(altText)[:380]) + "..."
			}

			primaryColor := "#2563EB"
			badgeBg := "#EFF6FF"
			badgeText := "#1D4ED8"
			headerBg := "#F8FAFC"
			displayBrand := strings.TrimSpace(brandName)
			switch brand {
			case "terrahome", "terra":
				primaryColor = "#A0522D"
				badgeBg = "#FDF2EC"
				badgeText = "#8C3D19"
				headerBg = "#FAF3EE"
				if displayBrand == "" {
					displayBrand = "Terra Home Studio"
				}
			case "zenslab":
				primaryColor = "#18181B"
				badgeBg = "#F4F4F5"
				badgeText = "#18181B"
				headerBg = "#F4F4F5"
				if displayBrand == "" {
					displayBrand = "Zenslab by Woodden"
				}
			case "emberandash", "ember", "ember_ash":
				primaryColor = "#B45309"
				badgeBg = "#FEF3C7"
				badgeText = "#92400E"
				headerBg = "#FFFBEB"
				if displayBrand == "" {
					displayBrand = "Ember and Ash"
				}
			case "wallcraft":
				primaryColor = "#0F172A"
				badgeBg = "#F1F5F9"
				badgeText = "#0F172A"
				headerBg = "#F8FAFC"
				if displayBrand == "" {
					displayBrand = "Wallcraft Thailand"
				}
			default:
				if displayBrand == "" {
					displayBrand = "Document"
				}
			}

			extBadge := "FILE"
			lowerName := strings.ToLower(fileLabel)
			if strings.HasSuffix(lowerName, ".pdf") {
				extBadge = "PDF"
			} else if strings.HasSuffix(lowerName, ".xlsx") || strings.HasSuffix(lowerName, ".xls") {
				extBadge = "XLSX"
			} else if strings.HasSuffix(lowerName, ".docx") || strings.HasSuffix(lowerName, ".doc") {
				extBadge = "DOC"
			}

			headerContents := []map[string]interface{}{}
			cleanLogo := strings.TrimSpace(brandLogo)
			if strings.HasPrefix(cleanLogo, "https://") {
				headerContents = append(headerContents, map[string]interface{}{
					"type": "box",
					"layout": "vertical",
					"width": "22px",
					"height": "22px",
					"cornerRadius": "99px",
					"flex": 0,
					"contents": []map[string]interface{}{
						{
							"type":       "image",
							"url":        cleanLogo,
							"size":       "full",
							"aspectMode": "cover",
							"aspectRatio": "1:1",
						},
					},
				})
			}
			headerContents = append(headerContents,
				map[string]interface{}{
					"type":   "text",
					"text":   displayBrand,
					"size":   "xs",
					"weight": "bold",
					"color":  badgeText,
					"flex":   1,
					"maxLines": 1,
				},
				map[string]interface{}{
					"type":            "box",
					"layout":          "vertical",
					"backgroundColor": badgeBg,
					"cornerRadius":    "6px",
					"paddingStart":    "6px",
					"paddingEnd":      "6px",
					"paddingTop":      "2px",
					"paddingBottom":   "2px",
					"flex":            0,
					"contents": []map[string]interface{}{
						{
							"type":   "text",
							"text":   extBadge,
							"size":   "xxs",
							"weight": "bold",
							"color":  badgeText,
						},
					},
				},
			)

			lineMessages = append(lineMessages, map[string]interface{}{
				"type":    "flex",
				"altText": altText,
				"contents": map[string]interface{}{
					"type": "bubble",
					"size": "kilo",
					"header": map[string]interface{}{
						"type":            "box",
						"layout":          "horizontal",
						"alignItems":      "center",
						"spacing":         "sm",
						"paddingAll":      "12px",
						"backgroundColor": headerBg,
						"contents":        headerContents,
					},
					"body": map[string]interface{}{
						"type":            "box",
						"layout":          "vertical",
						"spacing":         "xs",
						"paddingAll":      "14px",
						"backgroundColor": "#FFFFFF",
						"contents": []map[string]interface{}{
							{
								"type":     "text",
								"text":     fileLabel,
								"weight":   "bold",
								"size":     "sm",
								"color":    "#111827",
								"wrap":     true,
								"maxLines": 2,
							},
							{
								"type":  "text",
								"text":  "เอกสารแนบ · แตะปุ่มด้านล่างเพื่อเปิดดู",
								"size":  "xxs",
								"color": "#6B7280",
							},
						},
					},
					"footer": map[string]interface{}{
						"type":            "box",
						"layout":          "vertical",
						"paddingAll":      "12px",
						"paddingTop":      "0px",
						"backgroundColor": "#FFFFFF",
						"contents": []map[string]interface{}{
							{
								"type":   "button",
								"style":  "primary",
								"color":  primaryColor,
								"height": "sm",
								"action": map[string]interface{}{
									"type":  "uri",
									"label": "เปิดดู / ดาวน์โหลด",
									"uri":   mediaURL,
								},
							},
						},
					},
				},
			})
		} else {
			lineMessages = append(lineMessages, map[string]interface{}{
				"type": "text",
				"text": content,
			})
		}
		payloadBytes, _ = json.Marshal(map[string]interface{}{
			"to":       platformUserID,
			"messages": lineMessages,
		})
	case "facebook", "instagram":
		endpoint = "https://graph.facebook.com/v21.0/me/messages?access_token=" + url.QueryEscape(accessToken)
		var msgObj map[string]interface{}
		if msgType == "image" && mediaURL != "" {
			msgObj = map[string]interface{}{
				"attachment": map[string]interface{}{
					"type": "image",
					"payload": map[string]interface{}{
						"url":         mediaURL,
						"is_reusable": true,
					},
				},
			}
		} else if msgType == "file" && mediaURL != "" && platform == "facebook" {
			msgObj = map[string]interface{}{
				"attachment": map[string]interface{}{
					"type": "file",
					"payload": map[string]interface{}{
						"url":         mediaURL,
						"is_reusable": true,
					},
				},
			}
		} else if msgType == "file" && mediaURL != "" {
			textOut := mediaURL
			if content != "" {
				textOut = content + "\n" + mediaURL
			}
			msgObj = map[string]interface{}{
				"text": textOut,
			}
		} else {
			msgObj = map[string]interface{}{
				"text": content,
			}
		}
		payloadBytes, _ = json.Marshal(map[string]interface{}{
			"recipient": map[string]string{
				"id": platformUserID,
			},
			"message":        msgObj,
			"messaging_type": "RESPONSE",
		})
	default:
		return nil, fmt.Errorf("unsupported platform: %s", platform)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payloadBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to build outbound request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}

	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		s.updateOutboundMessageDelivery(ctx, input.MessageID, "failed", map[string]interface{}{
			"send_error": err.Error(),
			"failed_at":  time.Now().UTC().Format(time.RFC3339),
		})
		return nil, fmt.Errorf("ส่งข้อความไปยัง %s ไม่สำเร็จ: %w", platform, err)
	}
	defer resp.Body.Close()

	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		bodyStr := string(respBody)
		if (platform == "facebook" || platform == "instagram") && isMetaThreadControlError(bodyStr) {
			log.Printf("[ChatSendOutbound] %s (%s) thread control held by another app, attempting take_thread_control for %s", platform, brand, platformUserID)
			if takeErr := takeMetaThreadControl(ctx, client, platformUserID, accessToken); takeErr == nil {
				retryReq, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payloadBytes))
				if reqErr == nil {
					retryReq.Header.Set("Content-Type", "application/json")
					if authHeader != "" {
						retryReq.Header.Set("Authorization", authHeader)
					}
					if retryResp, doErr := client.Do(retryReq); doErr == nil {
						retryBody, _ := io.ReadAll(io.LimitReader(retryResp.Body, 4096))
						retryResp.Body.Close()
						if retryResp.StatusCode >= 200 && retryResp.StatusCode < 300 {
							log.Printf("[ChatSendOutbound] Auto-recovered thread control and sent via %s (%s) to %s", platform, brand, platformUserID)
							respBody = retryBody
							resp.StatusCode = retryResp.StatusCode
						} else {
							bodyStr = string(retryBody)
							resp.StatusCode = retryResp.StatusCode
						}
					}
				}
			} else {
				log.Printf("[ChatSendOutbound] take_thread_control failed for %s (%s): %v", platform, platformUserID, takeErr)
			}
		}
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[ChatSendOutbound] %s (%s) HTTP %d: %s", platform, brand, resp.StatusCode, string(respBody))
		errMsg := fmt.Sprintf("%s API error (HTTP %d): %s", strings.ToUpper(platform), resp.StatusCode, string(respBody))
		s.updateOutboundMessageDelivery(ctx, input.MessageID, "failed", map[string]interface{}{
			"send_error": errMsg,
			"failed_at":  time.Now().UTC().Format(time.RFC3339),
		})
		return nil, fmt.Errorf("%s", errMsg)
	}

	var extMsgID string
	var parsedResp map[string]interface{}
	if err := json.Unmarshal(respBody, &parsedResp); err == nil {
		if mid, ok := parsedResp["message_id"].(string); ok && strings.TrimSpace(mid) != "" {
			extMsgID = strings.TrimSpace(mid)
		} else if sentMsgs, ok := parsedResp["sentMessages"].([]interface{}); ok && len(sentMsgs) > 0 {
			if firstObj, ok := sentMsgs[0].(map[string]interface{}); ok {
				if lid, ok := firstObj["id"].(string); ok && strings.TrimSpace(lid) != "" {
					extMsgID = strings.TrimSpace(lid)
				}
			}
		}
	}

	confirmMeta := map[string]interface{}{
		"confirmed_at": time.Now().UTC().Format(time.RFC3339),
	}
	if extMsgID != "" {
		confirmMeta["external_message_id"] = extMsgID
	}
	s.updateOutboundMessageDelivery(ctx, input.MessageID, "sent", confirmMeta)

	log.Printf("[ChatSendOutbound] Sent via %s (%s) to %s (channel=%s, ext_id=%s)", platform, brand, platformUserID, channelID, extMsgID)

	return &ChatSendOutboundOutput{
		Success:           true,
		Platform:          platform,
		Brand:             brand,
		Message:           "sent",
		ExternalMessageID: extMsgID,
	}, nil
}

func isMetaThreadControlError(respBody string) bool {
	lower := strings.ToLower(respBody)
	return strings.Contains(respBody, "ควบคุมเธรด") ||
		strings.Contains(respBody, "แอพอื่น") ||
		strings.Contains(lower, "another app") ||
		strings.Contains(lower, "controlling this thread") ||
		strings.Contains(lower, "thread control") ||
		strings.Contains(lower, "take_thread_control")
}

func takeMetaThreadControl(ctx context.Context, client *http.Client, recipientID, pageAccessToken string) error {
	endpoint := "https://graph.facebook.com/v21.0/me/take_thread_control?access_token=" + url.QueryEscape(pageAccessToken)
	bodyBytes, _ := json.Marshal(map[string]interface{}{
		"recipient": map[string]string{
			"id": recipientID,
		},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}
