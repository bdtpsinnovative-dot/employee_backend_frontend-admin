package handler

import (
	"crypto/subtle"
	"net/http"
	"os"
	"strings"

	"github.com/Nattamon123/employee/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// DailyBackupHandler handles scheduled daily compressed backups to private R2.
type DailyBackupHandler struct {
	svc *service.DailyBackupService
}

func NewDailyBackupHandler(svc *service.DailyBackupService) *DailyBackupHandler {
	return &DailyBackupHandler{svc: svc}
}

func (h *DailyBackupHandler) TriggerDailyBackup(c *gin.Context) {
	expectedSecret := strings.TrimSpace(os.Getenv("CRON_SECRET"))
	if expectedSecret != "" {
		authHeader := strings.TrimSpace(c.GetHeader("Authorization"))
		expectedHeader := "Bearer " + expectedSecret
		if len(authHeader) != len(expectedHeader) || subtle.ConstantTimeCompare([]byte(authHeader), []byte(expectedHeader)) != 1 {
			c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "Unauthorized"})
			return
		}
	}

	if h.svc == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false,
			"error":   "Daily backup service is not configured (missing R2_BACKUP credentials)",
		})
		return
	}

	result, err := h.svc.Run(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"success": false,
			"error":   err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data":    result,
	})
}
