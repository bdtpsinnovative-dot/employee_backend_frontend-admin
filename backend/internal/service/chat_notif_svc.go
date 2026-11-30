package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strings"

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
