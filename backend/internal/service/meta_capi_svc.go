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
	"strings"
	"time"

	"github.com/google/uuid"
)

type MetaPurchaseEventInput struct {
	ConversationID string  `json:"conversation_id"`
	Amount         float64 `json:"amount"`
	OrderID        string  `json:"order_id,omitempty"`
}

type MetaPurchaseEventOutput struct {
	Success bool   `json:"success"`
	Sent    bool   `json:"sent"`
	Skipped bool   `json:"skipped"`
	Reason  string `json:"reason,omitempty"`
	EventID string `json:"event_id,omitempty"`
}

type metaCapiBrandConfig struct {
	DatasetID   string `json:"dataset_id"`
	AccessToken string `json:"access_token,omitempty"`
}

// SendMetaPurchaseEvent sends a business_messaging Purchase event to Meta Conversions API (CAPI)
// when an agent closes a won deal in HR Studio, so Meta Ads Manager tracks ROAS without manual entry in Meta Business Suite.
func (s *ChatNotificationService) SendMetaPurchaseEvent(ctx context.Context, input MetaPurchaseEventInput) (*MetaPurchaseEventOutput, error) {
	if s.db == nil {
		return nil, fmt.Errorf("database not configured")
	}
	convUUID, err := uuid.Parse(strings.TrimSpace(input.ConversationID))
	if err != nil {
		return nil, fmt.Errorf("invalid conversation_id")
	}
	if input.Amount <= 0 {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "amount_must_be_positive"}, nil
	}

	var platform, platformUserID, brand string
	err = s.db.QueryRowContext(ctx, `
		SELECT LOWER(platform), COALESCE(platform_user_id, ''), LOWER(COALESCE(brand, 'terrahome'))
		FROM chat_conversations
		WHERE id = $1
	`, convUUID).Scan(&platform, &platformUserID, &brand)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("conversation not found")
	}
	if err != nil {
		return nil, fmt.Errorf("failed to query conversation: %w", err)
	}

	if platform != "facebook" && platform != "instagram" {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "not_meta_platform"}, nil
	}
	platformUserID = strings.TrimSpace(platformUserID)
	if platformUserID == "" {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "missing_platform_user_id"}, nil
	}

	// Load Meta CAPI config from settings (key = 'chat_meta_capi_config')
	var rawConfig string
	err = s.db.QueryRowContext(ctx, `
		SELECT COALESCE(value::text, '')
		FROM settings
		WHERE key = 'chat_meta_capi_config'
		LIMIT 1
	`).Scan(&rawConfig)
	if err == sql.ErrNoRows || strings.TrimSpace(rawConfig) == "" {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "capi_not_configured"}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to load chat_meta_capi_config: %w", err)
	}

	var cfgMap map[string]metaCapiBrandConfig
	if err := json.Unmarshal([]byte(rawConfig), &cfgMap); err != nil {
		// Handle double-encoded JSON string if stored via JSON.stringify
		var unquoted string
		if uErr := json.Unmarshal([]byte(rawConfig), &unquoted); uErr == nil {
			_ = json.Unmarshal([]byte(unquoted), &cfgMap)
		}
	}

	brandCfg, ok := cfgMap[brand]
	if !ok || strings.TrimSpace(brandCfg.DatasetID) == "" {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "no_dataset_id_for_brand"}, nil
	}

	var pageID, pageToken string
	_ = s.db.QueryRowContext(ctx, `
		SELECT COALESCE(channel_id, ''), COALESCE(channel_access_token, '')
		FROM chat_channels
		WHERE LOWER(platform) = $1 AND LOWER(brand_slug) = $2
		ORDER BY is_active DESC, updated_at DESC
		LIMIT 1
	`, platform, brand).Scan(&pageID, &pageToken)

	if platform == "instagram" && strings.TrimSpace(pageID) == "" {
		// Fallback to facebook page_id of the same brand if needed
		_ = s.db.QueryRowContext(ctx, `
			SELECT COALESCE(channel_id, '')
			FROM chat_channels
			WHERE LOWER(platform) = 'facebook' AND LOWER(brand_slug) = $1
			LIMIT 1
		`, brand).Scan(&pageID)
	}

	capiToken := strings.TrimSpace(brandCfg.AccessToken)
	if capiToken == "" {
		capiToken = strings.TrimSpace(pageToken)
	}
	if capiToken == "" || strings.TrimSpace(pageID) == "" {
		return &MetaPurchaseEventOutput{Success: true, Skipped: true, Reason: "missing_page_id_or_token"}, nil
	}

	messagingChannel := "messenger"
	if platform == "instagram" {
		messagingChannel = "instagram"
	}

	eventID := strings.TrimSpace(input.OrderID)
	if eventID != "" {
		eventID = "hrstudio_" + eventID
	} else {
		eventID = fmt.Sprintf("hrstudio_%s_%d", convUUID.String(), time.Now().Unix())
	}

	payload := map[string]interface{}{
		"data": []map[string]interface{}{
			{
				"event_name":        "Purchase",
				"event_time":        time.Now().Unix(),
				"event_id":          eventID,
				"action_source":     "business_messaging",
				"messaging_channel": messagingChannel,
				"user_data": map[string]interface{}{
					"page_id":             strings.TrimSpace(pageID),
					"page_scoped_user_id": platformUserID,
				},
				"custom_data": map[string]interface{}{
					"currency": "THB",
					"value":    input.Amount,
				},
			},
		},
	}

	payloadBytes, _ := json.Marshal(payload)
	endpoint := fmt.Sprintf(
		"https://graph.facebook.com/v21.0/%s/events?access_token=%s",
		url.PathEscape(strings.TrimSpace(brandCfg.DatasetID)),
		url.QueryEscape(capiToken),
	)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payloadBytes))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 12 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Meta CAPI request failed: %w", err)
	}
	defer resp.Body.Close()

	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[MetaCAPI] %s (%s) HTTP %d: %s", platform, brand, resp.StatusCode, string(respBody))
		return nil, fmt.Errorf("Meta CAPI error (HTTP %d): %s", resp.StatusCode, string(respBody))
	}

	log.Printf("[MetaCAPI] Sent Purchase %.2f THB for %s (%s/%s, event_id=%s)", input.Amount, platformUserID, platform, brand, eventID)
	return &MetaPurchaseEventOutput{
		Success: true,
		Sent:    true,
		EventID: eventID,
	}, nil
}
