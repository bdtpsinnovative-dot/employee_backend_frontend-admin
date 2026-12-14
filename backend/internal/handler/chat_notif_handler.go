package handler

import (
	"encoding/json"
	"net/http"

	"github.com/Nattamon123/employee/backend/internal/service"
	"github.com/gin-gonic/gin"
)

type ChatNotificationHandler struct {
	svc *service.ChatNotificationService
}

func NewChatNotificationHandler(svc *service.ChatNotificationService) *ChatNotificationHandler {
	return &ChatNotificationHandler{svc: svc}
}

// supabaseWebhookPayload สำหรับรับ Database Webhook จาก Supabase
type supabaseWebhookPayload struct {
	Type   string                 `json:"type"`   // "INSERT", "UPDATE"
	Table  string                 `json:"table"`  // "chat_messages"
	Record map[string]interface{} `json:"record"` // ข้อมูลแถวที่ insert
}

// HandleIncomingMessage POST /api/chat/notify
// รับคำขอส่ง Push Notification เมื่อมีข้อความลูกค้าใหม่เข้ามา
func (h *ChatNotificationHandler) HandleIncomingMessage(c *gin.Context) {
	// อ่าน raw body เพื่อตรวจสอบรูปแบบ payload
	var rawBody map[string]interface{}
	if err := c.ShouldBindJSON(&rawBody); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid JSON payload: " + err.Error()})
		return
	}

	var input service.ChatNotifyInput

	// ตรวจสอบว่าเป็น Supabase Database Webhook format หรือไม่
	if _, hasRecord := rawBody["record"]; hasRecord {
		var sbWebhook supabaseWebhookPayload
		jsonBytes, _ := json.Marshal(rawBody)
		_ = json.Unmarshal(jsonBytes, &sbWebhook)

		rec := sbWebhook.Record
		if val, ok := rec["conversation_id"].(string); ok {
			input.ConversationID = val
		}
		if val, ok := rec["sender_type"].(string); ok {
			input.SenderType = val
		}
		if val, ok := rec["sender_name"].(string); ok {
			input.SenderName = val
		}
		if val, ok := rec["content"].(string); ok {
			input.Content = val
		}
		if val, ok := rec["message_type"].(string); ok {
			input.MessageType = val
		}
	} else {
		// รูปแบบ Direct JSON ปกติ (จาก n8n หรือ API client)
		jsonBytes, _ := json.Marshal(rawBody)
		_ = json.Unmarshal(jsonBytes, &input)
	}

	res, err := h.svc.HandleIncomingMessage(c.Request.Context(), input)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"ok":    false,
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"ok":         true,
		"data":       res,
		"sent_count": res.SentCount,
		"mode":       res.Mode,
		"message":    res.Message,
	})
}

// HandleSendOutbound POST /api/chat/send
// ส่งข้อความตอบกลับลูกค้าไปยัง LINE / Facebook / Instagram โดยตรงจาก backend
func (h *ChatNotificationHandler) HandleSendOutbound(c *gin.Context) {
	var input service.ChatSendOutboundInput
	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "Invalid JSON payload: " + err.Error()})
		return
	}

	res, err := h.svc.SendOutboundMessage(c.Request.Context(), input)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{
			"ok":    false,
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"ok":   true,
		"data": res,
	})
}

// HandleSendMetaPurchase POST /api/chat/meta-purchase
// ส่งยอดปิดการขาย (Purchase) เข้า Meta Conversions API สำหรับวัดผลโฆษณา
func (h *ChatNotificationHandler) HandleSendMetaPurchase(c *gin.Context) {
	var input service.MetaPurchaseEventInput
	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "Invalid JSON payload: " + err.Error()})
		return
	}

	res, err := h.svc.SendMetaPurchaseEvent(c.Request.Context(), input)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{
			"ok":    false,
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"ok":   true,
		"data": res,
	})
}
