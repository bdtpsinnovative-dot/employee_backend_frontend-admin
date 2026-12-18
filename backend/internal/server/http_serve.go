// internal/server/http_serve.go
package server

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"

	"github.com/Nattamon123/employee/backend/internal/config"
	"github.com/Nattamon123/employee/backend/internal/domain"
	"github.com/Nattamon123/employee/backend/internal/handler"
	"github.com/Nattamon123/employee/backend/internal/middleware"
	"github.com/Nattamon123/employee/backend/internal/perf"
	"github.com/Nattamon123/employee/backend/internal/repository"
	"github.com/Nattamon123/employee/backend/internal/service"
	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"sync"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sync/singleflight"
)

// Server เก็บ Gin engine และ dependencies ทั้งหมดของระบบ
type Server struct {
	router *gin.Engine
	cfg    *config.Config
}

// New สร้าง Server ใหม่ ต่อ DB, wire dependencies, และลงทะเบียน routes ทั้งหมด
func New(cfg *config.Config) (*Server, error) {
	// --- เชื่อมต่อฐานข้อมูล ---
	db, err := repository.NewDB(cfg.SupabaseDatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("เชื่อมต่อฐานข้อมูลล้มเหลว: %w", err)
	}

	// --- สร้าง Repositories (ชั้นจัดการ SQL) ---
	userRepo := repository.NewUserRepo(db)
	attendanceRepo := repository.NewAttendanceRepo(db)
	leaveRepo := repository.NewLeaveRepo(db)
	leaveQuotaRepo := repository.NewLeaveQuotaRepo(db)
	offsiteRepo := repository.NewOffsiteRepo(db)
	holidayRepo := repository.NewHolidayRepo(db)
	shippingScheduleRepo := repository.NewShippingScheduleRepo(db)
	locationRepo := repository.NewLocationRepo(db)
	taskRepo := repository.NewTaskRepo(db)
	brandRepo := repository.NewBrandRepo(db)
	categoryRepo := repository.NewTaskCategoryRepo(db)
	subItemRepo := repository.NewTaskSubItemRepo(db)
	listRepo := repository.NewTaskListRepo(db)
	cardRepo := repository.NewTaskCardRepo(db)
	attachmentRepo := repository.NewCardAttachmentRepo(db)
	taskEventRepo := repository.NewTaskEventRepo(db)
	commentRepo := repository.NewCardCommentRepo(db)
	assigneeRepo := repository.NewCardAssigneeRepo(db)
	notifRepo := repository.NewNotificationRepo(db)
	settingRepo := repository.NewSettingRepo(db)
	backupRepo := repository.NewBackupRepo(db)
	piRecordRepo := repository.NewPIRecordRepo(db, cfg.WallcraftPIRecordsAPIURL, cfg.WallcraftPIRecordsAPIKey)
	if err := backupRepo.EnsureTable(context.Background()); err != nil {
		return nil, fmt.Errorf("backup table migration failed: %w", err)
	}
	if err := piRecordRepo.EnsureTable(context.Background()); err != nil {
		return nil, fmt.Errorf("PI Record table migration failed: %w", err)
	}

	// Run card_attachments table migration (idempotent)
	if err := attachmentRepo.EnsureTable(context.Background()); err != nil {
		fmt.Printf("Warning: card_attachments table migration failed: %v\n", err)
	}
	if err := taskEventRepo.EnsureTable(context.Background()); err != nil {
		return nil, fmt.Errorf("task activity table migration failed: %w", err)
	}
	if err := shippingScheduleRepo.EnsureTable(context.Background()); err != nil {
		return nil, fmt.Errorf("shipping schedules table migration failed: %w", err)
	}

	// --- สร้าง Services (ชั้น Business Logic) ---
	firebaseSvc := service.NewFirebaseService()
	userSvc := service.NewUserService(userRepo)
	settingSvc := service.NewSettingService(settingRepo)
	attendanceSvc := service.NewAttendanceService(attendanceRepo, locationRepo, offsiteRepo, holidayRepo, userRepo, settingRepo, cfg)
	leaveSvc := service.NewLeaveService(leaveRepo, leaveQuotaRepo)
	offsiteSvc := service.NewOffsiteService(offsiteRepo)
	holidaySvc := service.NewHolidayService(holidayRepo)
	locationSvc := service.NewLocationService(locationRepo)
	notifSvc := service.NewNotificationService(notifRepo, userRepo, firebaseSvc)
	chatNotifSvc := service.NewChatNotificationService(db, firebaseSvc, notifRepo)
	taskSvc := service.NewTaskService(taskRepo, userRepo, firebaseSvc, notifSvc)
	storageSvc, err := service.NewStorageService()
	if err != nil {
		fmt.Printf("Warning: Could not initialize StorageService (R2): %v\n", err)
	}

	// --- สร้าง Handlers (ชั้นรับ HTTP Request) ---
	authH := handler.NewAuthHandler(cfg.SupabaseURL, cfg.SupabaseAnonKey)
	userH := handler.NewUserHandler(userSvc)
	attendanceH := handler.NewAttendanceHandler(attendanceSvc)
	leaveH := handler.NewLeaveHandler(leaveSvc, userSvc, notifSvc)
	offsiteH := handler.NewOffsiteHandler(offsiteSvc, userSvc, notifSvc)
	holidayH := handler.NewHolidayHandler(holidaySvc)
	shippingScheduleH := handler.NewShippingScheduleHandler(shippingScheduleRepo)
	adminH := handler.NewAdminHandler(userSvc, leaveSvc, offsiteSvc, attendanceSvc, locationSvc, firebaseSvc, notifSvc)
	taskH := handler.NewTaskHandler(taskSvc, subItemRepo, taskEventRepo, listRepo, cardRepo, taskRepo)
	brandCategoryH := handler.NewBrandCategoryHandler(brandRepo, categoryRepo, subItemRepo, listRepo, cardRepo, attachmentRepo, commentRepo, assigneeRepo, notifSvc, taskEventRepo, userRepo)
	taskEventH := handler.NewTaskEventHandler(taskEventRepo)
	notifH := handler.NewNotificationHandler(notifSvc)
	settingH := handler.NewSettingHandler(settingSvc)
	piRecordH := handler.NewPIRecordHandler(piRecordRepo)
	chatNotifH := handler.NewChatNotificationHandler(chatNotifSvc)

	// ระบบตรวจเวลาและส่งแจ้งเตือนเช็คอินเข้างานล่วงหน้า 5 นาที
	reminderSvc := service.NewAttendanceReminderService(
		userRepo,
		attendanceRepo,
		leaveRepo,
		offsiteRepo,
		holidayRepo,
		firebaseSvc,
		notifSvc,
	)
	reminderSvc.StartBackgroundWorker(context.Background())
	chatNotifSvc.StartMetaFallbackSync(context.Background())
	reminderH := handler.NewAttendanceReminderHandler(reminderSvc)

	maintenanceGate := middleware.NewMaintenanceGate()
	var backupH *handler.BackupHandler
	localBackupDir := os.Getenv("BACKUP_LOCAL_DIR")
	if localBackupDir == "" {
		localBackupDir = ".data/backups"
	}
	isProduction := strings.EqualFold(strings.TrimSpace(cfg.AppEnv), "production")
	useR2BackupStorage := isProduction || strings.EqualFold(strings.TrimSpace(os.Getenv("BACKUP_STORAGE")), "r2")
	var backupStorage *service.StorageService
	var backupErr error
	if useR2BackupStorage {
		if storageSvc == nil {
			backupErr = fmt.Errorf("R2 backup storage ยังไม่พร้อมใช้งาน: กรุณาตั้งค่า R2 credentials")
		} else {
			backupStorage = storageSvc
		}
	} else {
		backupStorage, backupErr = service.NewLocalStorageService(localBackupDir)
	}
	var backupSvc *service.BackupService
	if backupErr == nil {
		backupSvc, backupErr = service.NewBackupService(
			backupRepo,
			db,
			cfg.SupabaseDatabaseURL,
			backupStorage,
			maintenanceGate,
			cfg.AppEnv,
			cfg.BackupRestoreEnabled,
			isProduction || cfg.BackupRestoreEnabled,
			cfg.BackupRestoreTarget,
		)
	}
	if backupErr != nil {
		fmt.Printf("Warning: Could not initialize BackupService: %v\n", backupErr)
	} else {
		backupH = handler.NewBackupHandler(backupSvc)
	}
	var uploadH *handler.UploadHandler
	if storageSvc != nil {
		uploadH = handler.NewUploadHandler(storageSvc)
	}

	var dailyBackupSvc *service.DailyBackupService
	if backupR2Storage, err := service.NewBackupR2StorageService(); err == nil {
		dailyBackupSvc = service.NewDailyBackupService(db, backupR2Storage)
	} else {
		fmt.Printf("Warning: Could not initialize DailyBackup R2 storage: %v\n", err)
	}
	dailyBackupH := handler.NewDailyBackupHandler(dailyBackupSvc)

	// POS & Dispatch
	posRepo := repository.NewPosRepo(db)
	posSvc := service.NewPosService(posRepo)
	posH := handler.NewPosHandler(posSvc)

	// --- สร้าง Router และลงทะเบียน Routes ---
	router := gin.Default()
	router.Use(perf.Middleware())

	// CORS — อนุญาตให้ frontend เรียก API ข้าม origin ได้
	router.Use(cors.New(cors.Config{
		AllowOriginFunc:  func(origin string) bool { return true },
		AllowMethods:     []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowHeaders:     []string{"Origin", "Content-Type", "Authorization", "Accept", "User-Agent", "Cache-Control"},
		ExposeHeaders:    []string{"Server-Timing"},
		AllowCredentials: true,
	}))

	registerRoutes(router, cfg, userSvc, authH, userH, attendanceH, leaveH, offsiteH, holidayH, shippingScheduleH, adminH, uploadH, taskH, brandCategoryH, taskEventH, notifH, settingH, piRecordH, reminderH, backupH, dailyBackupH, posH, chatNotifH, maintenanceGate)

	return &Server{router: router, cfg: cfg}, nil
}

// Run เริ่มต้น HTTP server
func (s *Server) Run() error {
	return s.router.Run(":" + s.cfg.Port)
}

// registerRoutes ลงทะเบียน API endpoints ทั้งหมด แบ่ง 3 กลุ่ม:
// 1. Public   — ไม่ต้อง JWT (สมัครสมาชิก)
// 2. Employee — ต้อง JWT + บัญชี active (เช็คอิน, ลา, ดูวันหยุด)
// 3. Admin    — ต้อง JWT + active + role admin (อนุมัติ, จัดการพนักงาน)
func registerRoutes(
	r *gin.Engine,
	cfg *config.Config,
	userSvc *service.UserService,
	authH *handler.AuthHandler,
	userH *handler.UserHandler,
	attendanceH *handler.AttendanceHandler,
	leaveH *handler.LeaveHandler,
	offsiteH *handler.OffsiteHandler,
	holidayH *handler.HolidayHandler,
	shippingScheduleH *handler.ShippingScheduleHandler,
	adminH *handler.AdminHandler,
	uploadH *handler.UploadHandler,
	taskH *handler.TaskHandler,
	brandCategoryH *handler.BrandCategoryHandler,
	taskEventH *handler.TaskEventHandler,
	notifH *handler.NotificationHandler,
	settingH *handler.SettingHandler,
	piRecordH *handler.PIRecordHandler,
	reminderH *handler.AttendanceReminderHandler,
	backupH *handler.BackupHandler,
	dailyBackupH *handler.DailyBackupHandler,
	posH *handler.PosHandler,
	chatNotifH *handler.ChatNotificationHandler,
	maintenanceGate *middleware.MaintenanceGate,
) {
	// ตรวจสอบว่า server ยังทำงานอยู่ (ไม่ต้องล็อกอิน)
	r.GET("/ping", func(c *gin.Context) {
		c.JSON(200, gin.H{"status": "ok", "service": "nexhr-api"})
	})

	// ─── ระบบตรวจสอบเวอร์ชันแอปพลิเคชัน (สาธารณะ) ───
	r.GET("/api/check-update", settingH.CheckUpdate)
	r.GET("/check-update", settingH.CheckUpdate)

	// ─── ระบบแจ้งเตือนแชท Omnichannel (สำหรับ n8n หรือ Database Webhook) ───
	r.POST("/api/chat/notify", chatNotifH.HandleIncomingMessage)
	r.POST("/api/v1/chat/notify", chatNotifH.HandleIncomingMessage)

	// ─── ระบบทริกเกอร์แจ้งเตือนเช็คอินเข้างาน (สำหรับ Cron / Background Trigger) ───
	r.GET("/api/v1/cron/checkin-reminders", reminderH.TriggerReminders)
	r.POST("/api/v1/cron/checkin-reminders", reminderH.TriggerReminders)
	r.GET("/cron/checkin-reminders", reminderH.TriggerReminders)
	r.POST("/cron/checkin-reminders", reminderH.TriggerReminders)

	// ─── ระบบสำรองข้อมูลรายวันแบบบีบอัดลง Private R2 (เก็บ 7 วัน) ───
	r.GET("/api/v1/cron/daily-backup", dailyBackupH.TriggerDailyBackup)
	r.POST("/api/v1/cron/daily-backup", dailyBackupH.TriggerDailyBackup)

	// สร้าง KeyManager เพื่อดึงและแคช Public Keys จาก Supabase JWKS (สำหรับยืนยัน ES256 tokens)
	keyManager := middleware.NewKeyManager(cfg.SupabaseURL, cfg.SupabaseAnonKey)
	loadUser := LoadUserMiddleware(userSvc)

	// ─── เส้นทางสาธารณะ (ไม่ต้องล็อกอิน) ──────────────────
	// จัดการซื้อ-ขาย (PI Record) ดูข้อมูลได้โดยไม่ต้องล็อกอิน
	r.GET("/api/pi-records", maintenanceGate.ReadOnlyDuringRestore(), piRecordH.List)

	auth := r.Group("/auth")
	{
		auth.POST("/signup", authH.SignUp)        // สมัคร Supabase Auth ผ่าน backend
		auth.POST("/login", authH.Login)          // ล็อกอิน Supabase Auth ผ่าน backend
		auth.POST("/refresh", authH.RefreshToken) // ต่ออายุ Token ผ่าน backend
		auth.POST("/register", userH.Register)    // ล็อกอินครั้งแรก → สร้าง user สถานะ pending
	}

	// ─── เส้นทางพนักงาน (ต้องล็อกอิน + บัญชี active) ──────
	// JWT is required, but active status is not, so pending users can re-enroll.
	account := r.Group("/api")
	account.Use(middleware.JWTAuth(cfg.SupabaseJWTSecret, keyManager))
	account.Use(loadUser)
	account.Use(maintenanceGate.ReadOnlyDuringRestore())
	{
		account.GET("/users/me", userH.GetMe)
		account.PUT("/users/me/profile", userH.CompleteProfile)
		account.PUT("/users/me/face", userH.UpdateFace)
		if uploadH != nil {
			account.POST("/upload", uploadH.UploadImage)
		}
	}

	api := r.Group("/api")
	api.Use(middleware.JWTAuth(cfg.SupabaseJWTSecret, keyManager)) // ตรวจ JWT จาก Supabase
	api.Use(loadUser)                                              // ดึงข้อมูล user จาก DB ฝังลง Context
	api.Use(middleware.RequireActive())                            // บล็อคบัญชี pending/disabled
	api.Use(maintenanceGate.ReadOnlyDuringRestore())
	{
		if uploadH != nil {
			api.DELETE("/upload", uploadH.DeleteUpload)
		}

		// ข้อมูลผู้ใช้
		api.GET("/users", adminH.ListUsers)                        // ดึงรายชื่อพนักงานทั้งหมด (สำหรับมอบหมายงาน)
		api.POST("/chat/send", chatNotifH.HandleSendOutbound)      // ส่งข้อความตอบกลับลูกค้าไปยัง LINE/Facebook/IG โดยตรง
		api.POST("/chat/meta-purchase", chatNotifH.HandleSendMetaPurchase) // ส่งยอดปิดการขายเข้า Meta Conversions API
		api.GET("/users/team-members", userH.GetTeamMembers)       // ดึงสมาชิกทีมของผู้ใช้ปัจจุบัน
		api.PUT("/users/me/device", userH.BindDevice)              // ผูกเครื่องมือถือ
		api.PUT("/users/me/fcm-token", userH.UpdateFcmToken)       // บันทึก FCM Token
		api.PUT("/users/me/profile/info", userH.UpdateProfileInfo) // อัปเดตชื่อและรูปโปรไฟล์

		// เข้า-ออกงาน
		api.POST("/attendance/checkin", attendanceH.CheckIn)   // เช็คอิน (ตรวจ GPS + Device)
		api.POST("/attendance/checkout", attendanceH.CheckOut) // เช็คเอาท์
		api.GET("/attendance", attendanceH.GetByDate)          // ดูสถานะวันนี้ ?date=2026-07-02
		api.GET("/attendance/history", attendanceH.History)    // ดูประวัติย้อนหลัง ?month=2026-07
		api.GET("/attendance/summary", attendanceH.GetSummary) // สรุปเวลาทำงานของทุกคนวันนี้
		api.GET("/attendance/all", adminH.GetAllAttendance)    // ดูสถิติเข้างานทุกคน (สำหรับหน้าแดชบอร์ด)

		// ข้อมูลภาพรวมสำหรับแดชบอร์ด
		api.GET("/requests/all", adminH.GetAllRequests)      // ดูคำขอทั้งหมด (สำหรับหน้าแดชบอร์ด)
		api.GET("/users/:id/history", adminH.GetUserHistory) // ดูประวัติรายบุคคล (สำหรับหน้าแดชบอร์ด)

		// ใบลา
		api.POST("/leaves", leaveH.Create)          // ส่งใบลา
		api.GET("/leaves", leaveH.ListMine)         // ดูใบลาของตัวเอง
		api.PUT("/leaves/:id", leaveH.Update)       // แก้ไขใบลา
		api.DELETE("/leaves/:id", leaveH.Delete)    // ยกเลิกใบลา
		api.GET("/leaves/quota", leaveH.GetMyQuota) // ดูโควต้าวันลา

		// ขอออกหน้างาน
		api.POST("/offsite", offsiteH.Create)       // ส่งคำขอออกหน้างาน
		api.GET("/offsite", offsiteH.ListMine)      // ดูคำขอของตัวเอง
		api.PUT("/offsite/:id", offsiteH.Update)    // แก้ไขคำขอออกหน้างาน
		api.DELETE("/offsite/:id", offsiteH.Delete) // ยกเลิกคำขอออกหน้างาน

		// วันหยุด
		api.GET("/holidays", holidayH.List) // ดูวันหยุดทั้งปี ?year=2026

		// แผนขนส่ง (ทุกคนที่ล็อกอินดูและแก้ไขได้)
		api.GET("/shipping-schedules/branches", shippingScheduleH.ListBranches)
		api.GET("/shipping-schedules", shippingScheduleH.List)
		api.POST("/shipping-schedules", shippingScheduleH.Create)
		api.PUT("/shipping-schedules/:id", shippingScheduleH.Update)
		api.DELETE("/shipping-schedules/:id", shippingScheduleH.Delete)

		// จุดทำงาน
		api.GET("/locations", adminH.ListLocations) // ดูจุดทำงานทั้งหมด (สำหรับตรวจ Geofence)

		// มอบหมายงาน (Tasks)
		api.GET("/tasks", taskH.ListMyTasks)                       // ดูงานที่ได้รับมอบหมายของตนเอง
		api.GET("/tasks/sales", taskH.ListSalesTasks)              // งานในพื้นที่ Sales
		api.POST("/tasks/sales", taskH.CreateSalesTask)            // Sales/Admin สร้างงาน Sales
		api.GET("/tasks/:id", taskH.GetTask)                       // ดึงรายละเอียดงานหลักตาม ID
		api.GET("/tasks/daily-lists", taskH.ListAllDailyTaskLists) // ดูรายการงานทั้งหมด (รายวัน)
		api.GET("/tasks/trash", taskH.ListTrashTasks)              // ดูงานในถังขยะ
		api.GET("/tasks/content", taskH.ListContentTasks)          // ดึงงานทั้งหมด (ทุก user) สำหรับ Content Calendar

		api.POST("/tasks", taskH.CreateTask)                                       // เพิ่มงานใหม่
		api.POST("/tasks/:id/restore", taskH.RestoreTask)                          // กู้คืนงานจากถังขยะ
		api.PUT("/tasks/:id", taskH.UpdateTask)                                    // อัปเดตรายละเอียดงาน (เจ้าของงานเท่านั้น)
		api.PATCH("/tasks/:id", taskH.UpdateTask)                                  // แก้ไขรายละเอียดและผู้รับผิดชอบงาน (เจ้าของงานเท่านั้น)
		api.DELETE("/tasks/:id", taskH.DeleteTask)                                 // ลบงาน (เจ้าของงานเท่านั้น)
		api.PATCH("/tasks/:id/status", taskH.UpdateTaskStatus)                     // อัปเดตสถานะงาน (พนักงาน)
		api.POST("/tasks/:id/approve", taskH.ApproveTask)                          // อนุมัติงาน (แอดมิน)
		api.POST("/tasks/:id/star", taskH.ToggleStarTask)                          // ติดดาวงานหลัก
		api.PATCH("/tasks/sub-items/:id/toggle", brandCategoryH.ToggleTaskSubItem) // เปลี่ยนสถานะรายการย่อย (พนักงาน)
		api.GET("/tasks/:id/sub-items", brandCategoryH.ListTaskSubItems)           // ดึงรายการย่อยของงาน (พนักงาน + แอดมิน)
		api.POST("/tasks/:id/sub-items", brandCategoryH.CreateTaskSubItem)         // เพิ่มรายการย่อย (พนักงาน + แอดมิน)
		api.GET("/tasks/:id/trello", brandCategoryH.GetTaskTrelloBoard)            // ดึงบอร์ด Trello (Lists -> Cards -> SubItems)
		api.GET("/tasks/:id/events", taskEventH.ListByTask)
		api.POST("/tasks/:id/events", taskEventH.AddComment)
		api.POST("/tasks/:id/lists", brandCategoryH.CreateTaskList)                              // เพิ่ม List/รายการ
		api.DELETE("/tasks/lists/:id", brandCategoryH.DeleteTaskList)                            // ลบ List/รายการ
		api.GET("/tasks/:id/trello/trash", brandCategoryH.GetTaskTrelloBoardTrash)               // ดึงรายการที่ถูกลบ (ถังขยะ)
		api.POST("/tasks/lists/:id/restore", brandCategoryH.RestoreTaskList)                     // กู้คืน List/รายการ
		api.PATCH("/tasks/lists/:id", brandCategoryH.UpdateTaskList)                             // อัปเดต List/รายการ (ลำดับ)
		api.POST("/tasks/lists/:id/cards", brandCategoryH.CreateTaskCard)                        // เพิ่ม Card/การ์ด
		api.PATCH("/tasks/cards/:id", brandCategoryH.UpdateTaskCard)                             // อัปเดต Card (ชื่อ/รายละเอียด/สถานะ)
		api.DELETE("/tasks/cards/:id", brandCategoryH.DeleteTaskCard)                            // ลบ Card/การ์ด
		api.POST("/tasks/cards/:id/sub-items", brandCategoryH.CreateCardSubItem)                 // เพิ่ม Sub-item ใน Card
		api.PATCH("/tasks/sub-items/:id/detail", brandCategoryH.UpdateCardSubItemDetail)         // อัปเดตรายละเอียดรายการย่อย (พนักงาน + แอดมิน)
		api.DELETE("/tasks/sub-items/:id", brandCategoryH.DeleteTaskSubItem)                     // ลบรายการย่อย
		api.POST("/tasks/sub-items/:id/verifications", brandCategoryH.CreateSubItemVerification) // บันทึกผลการตรวจสอบรายการย่อย
		api.POST("/tasks/cards/:id/attachments", brandCategoryH.CreateCardAttachment)            // เพิ่มไฟล์แนบในการ์ด
		api.GET("/tasks/cards/:id/attachments", brandCategoryH.ListCardAttachments)              // ดึงไฟล์แนบทั้งหมดของการ์ด
		api.DELETE("/tasks/cards/attachments/:id", brandCategoryH.DeleteCardAttachment)          // ลบไฟล์แนบ
		api.PATCH("/tasks/cards/attachments/:id", brandCategoryH.UpdateCardAttachment)           // แก้ไขไฟล์แนบ

		// Card Comments (rich text, @mention)
		api.GET("/tasks/cards/:id/comments", brandCategoryH.GetCardComments)                 // ดึงคอมเมนต์ของการ์ด
		api.POST("/tasks/cards/:id/comments", brandCategoryH.CreateCardComment)              // เพิ่มคอมเมนต์
		api.PATCH("/tasks/cards/:id/comments/:commentId", brandCategoryH.UpdateCardComment)  // แก้ไขคอมเมนต์
		api.DELETE("/tasks/cards/:id/comments/:commentId", brandCategoryH.DeleteCardComment) // ลบคอมเมนต์

		// Card Assignees
		api.GET("/tasks/cards/:id/assignees", brandCategoryH.GetCardAssignees)    // ดึงผู้รับผิดชอบการ์ด
		api.PUT("/tasks/cards/:id/assignees", brandCategoryH.UpdateCardAssignees) // ตั้งผู้รับผิดชอบการ์ด

		// Task Members (สมาชิก project/task สำหรับ picker)
		api.GET("/tasks/:id/members", brandCategoryH.GetTaskMembers) // ดึงสมาชิกทั้งหมดของงาน

		// การแจ้งเตือน (Notifications)
		api.GET("/notifications", notifH.GetMyNotifications)     // ดึงรายการแจ้งเตือน
		api.PATCH("/notifications/read-all", notifH.MarkAllRead) // mark ทั้งหมดว่าอ่านแล้ว
		api.PATCH("/notifications/:id/read", notifH.MarkRead)    // mark รายการเดียวว่าอ่านแล้ว

		// การตั้งค่าระบบ (Settings)
		api.GET("/settings/checkin-mode", settingH.GetCheckInMode)

		// ข้อมูลแบรนด์และหมวดหมู่ของพนักงาน
		api.GET("/brands", brandCategoryH.ListBrands)
		api.GET("/task-categories", brandCategoryH.ListTaskCategories)

		// ─── POS & Dispatch (ระบบขายและขนส่ง) ───
		pos := api.Group("/pos")
		{
			pos.GET("/products", posH.GetProducts)
			pos.GET("/furniture", posH.GetFurniture)
			pos.GET("/slabs", posH.GetSlabs)
			pos.POST("/custom-product", posH.CreateCustomProduct)
			pos.POST("/coupons/validate", posH.ValidateCoupon)
			pos.POST("/checkout", posH.Checkout)
			pos.POST("/quotes", posH.CreateQuote)
			pos.GET("/dispatches", posH.GetDispatches)
			pos.POST("/dispatches/approve", posH.ApproveDispatch)
			pos.POST("/dispatches/ship", posH.ShipDispatch)
			pos.POST("/dispatches/cancel", posH.CancelDispatch)
			pos.POST("/dispatches/update-customer", posH.UpdateCustomer)
		}
	}

	// ─── เส้นทางแอดมิน (ต้องล็อกอิน + active + role admin) ─
	admin := r.Group("/admin")
	admin.Use(middleware.JWTAuth(cfg.SupabaseJWTSecret, keyManager))
	admin.Use(loadUser)
	admin.Use(middleware.RequireActive())
	admin.Use(middleware.RequireAdmin())
	admin.Use(maintenanceGate.ReadOnlyDuringRestore())
	{
		if backupH != nil {
			admin.GET("/backups/config", backupH.Config)
			admin.GET("/backups", backupH.List)
			admin.POST("/backups", backupH.Create)
			admin.GET("/backups/:id", backupH.Get)
			admin.POST("/backups/:id/restore", backupH.Restore)
		}

		// จัดการพนักงาน
		admin.GET("/users", adminH.ListUsers)                            // ดูรายชื่อพนักงานทั้งหมด
		admin.GET("/users/:id/history", adminH.GetUserHistory)           // ดึงประวัติรายคน
		admin.GET("/history/monthly", adminH.GetMonthlyHistory)          // ดึงประวัติเข้างานแบบรวมรายเดือน (N+1 fix)
		admin.PUT("/users/:id", adminH.UpdateUser)                       // แก้ไขข้อมูลพนักงาน (Role, Name, etc.)
		admin.PUT("/users/:id/work-schedule", adminH.UpdateWorkSchedule) // แก้ไขเวลาทำงานรายบุคคล
		admin.PATCH("/users/:id/approve", adminH.ApproveUser)            // อนุมัติบัญชีพนักงาน
		admin.PATCH("/users/:id/disable", adminH.DisableUser)            // ปิดบัญชีพนักงาน
		admin.PATCH("/users/:id/unbind-device", adminH.UnbindDevice)     // ปลดล็อคเครื่องมือถือ
		admin.GET("/settings/profile-teams", settingH.GetProfileTeams)
		admin.POST("/settings/profile-teams", settingH.AddProfileTeam)
		admin.GET("/settings/app-release", settingH.CheckUpdate)
		admin.PUT("/settings/app-release", settingH.UpdateAppRelease)
		admin.GET("/settings/teams", settingH.GetTeams)
		admin.POST("/settings/teams", settingH.CreateTeam)
		admin.GET("/settings/positions", settingH.GetPositions)
		admin.POST("/settings/positions", settingH.CreatePosition)

		admin.GET("/users/:id/quota", leaveH.GetUserQuota)    // ดูโควต้าวันลาพนักงาน
		admin.PUT("/users/:id/quota", leaveH.UpdateUserQuota) // อัปเดตโควต้าวันลาพนักงาน

		// อนุมัติคำขอ
		admin.GET("/requests/pending", adminH.GetPendingRequests)      // ดูคำขอที่รออนุมัติ
		admin.GET("/requests/all", adminH.GetAllRequests)              // ดูคำขอทั้งหมดทุกสถานะ (ประวัติ)
		admin.PATCH("/leaves/:id/status", adminH.UpdateLeaveStatus)    // อนุมัติ/ปฏิเสธใบลา
		admin.PATCH("/offsite/:id/status", adminH.UpdateOffsiteStatus) // อนุมัติ/ปฏิเสธออกหน้างาน

		// ภาพรวมเข้างาน
		admin.GET("/attendance", adminH.GetAllAttendance)         // ดูสถิติเข้างานทุกคน ?date=2026-07-02
		admin.POST("/attendance/manual", adminH.ManualAttendance) // บันทึกเข้างานด้วยมือ (กรณีพิเศษ)
		admin.PATCH("/attendance/:id", adminH.UpdateAttendance)   // แก้ไขเวลา/สถานะพร้อม audit

		// จัดการวันหยุด
		admin.POST("/holidays", holidayH.Create)       // เพิ่มวันหยุด
		admin.DELETE("/holidays/:id", holidayH.Delete) // ลบวันหยุด

		// จัดการจุดทำงาน (Geofence)
		admin.GET("/locations", adminH.ListLocations)         // ดูจุดทำงานทั้งหมด
		admin.POST("/locations", adminH.CreateLocation)       // เพิ่มจุดทำงาน (สาขาใหม่)
		admin.PUT("/locations/:id", adminH.UpdateLocation)    // แก้ไขจุดทำงาน
		admin.DELETE("/locations/:id", adminH.DeleteLocation) // ปิดใช้งานจุดทำงาน

		// จัดการงาน (Tasks)
		admin.POST("/tasks", taskH.CreateTask)  // มอบหมายงานใหม่
		admin.GET("/tasks", taskH.ListAllTasks) // ดึงงานของทุกคน
		admin.GET("/tasks/events", taskEventH.ListAll)
		admin.DELETE("/tasks/:id", taskH.DeleteTask)                       // ลบงาน
		admin.GET("/tasks/:id/sub-items", brandCategoryH.ListTaskSubItems) // ดึง sub-items ของ task

		// จัดการ Brand
		admin.GET("/brands", brandCategoryH.ListBrands)          // ดึง Brand ทั้งหมด
		admin.POST("/brands", brandCategoryH.CreateBrand)        // เพิ่ม Brand ใหม่
		admin.PUT("/brands/order", brandCategoryH.ReorderBrands) // จัดลำดับ Brand
		admin.DELETE("/brands/:id", brandCategoryH.DeleteBrand)  // ลบ Brand
		admin.PUT("/brands/:id/responsibilities", brandCategoryH.UpdateBrandResponsibilities)

		// จัดการหมวดหมู่งาน (Task Categories)
		admin.GET("/task-categories", brandCategoryH.ListTaskCategories)        // ดึงหมวดหมู่ทั้งหมด
		admin.POST("/task-categories", brandCategoryH.CreateTaskCategory)       // เพิ่มหมวดหมู่ใหม่
		admin.DELETE("/task-categories/:id", brandCategoryH.DeleteTaskCategory) // ลบหมวดหมู่

		// จัดการตั้งค่าระบบ (Settings)
		admin.PUT("/settings/checkin-mode", settingH.SetCheckInMode)
	}
}

type cachedUserItem struct {
	user      *domain.User
	expiresAt time.Time
}

var (
	userAuthCache   = make(map[string]cachedUserItem)
	userAuthCacheMu sync.RWMutex
)

// LoadUserMiddleware ดึงข้อมูลผู้ใช้จากฐานข้อมูลด้วย auth_id และฝัง user_id, role, status ลง Context
func LoadUserMiddleware(userSvc *service.UserService) gin.HandlerFunc {
	var userLoads singleflight.Group
	return func(c *gin.Context) {
		authIDStr, exists := c.Get(middleware.ContextKeyAuthID)
		if !exists {
			c.Next()
			return
		}

		authID, err := uuid.Parse(authIDStr.(string))
		if err != nil {
			c.Next()
			return
		}

		// 1. ตรวจสอบ In-Memory Cache ก่อน เพื่อลดการยิงไป Supabase Database
		userAuthCacheMu.RLock()
		cached, found := userAuthCache[authID.String()]
		userAuthCacheMu.RUnlock()
		if found && time.Now().Before(cached.expiresAt) && cached.user != nil {
			user := cached.user
			c.Set(middleware.ContextKeyUserID, user.ID)
			c.Set(middleware.ContextKeyRole, user.Role)
			c.Set(middleware.ContextKeyStatus, user.Status)
			c.Set(middleware.ContextKeyUser, user)
			c.Set("user_fullname", user.FullName())
			c.Next()
			return
		}

		// 2. ถ้าไม่มีใน Cache หรือหมดอายุ ให้ดึงจาก DB แล้วเก็บ Cache 60 วินาที
		loaded, err, _ := userLoads.Do(authID.String(), func() (any, error) {
			return userSvc.GetByAuthID(c.Request.Context(), authID)
		})
		var user *domain.User
		if loadedUser, ok := loaded.(*domain.User); ok && loadedUser != nil {
			userCopy := *loadedUser
			user = &userCopy
		}
		if err != nil || user == nil {
			emailStr := ""
			if em, exists := c.Get(middleware.ContextKeyEmail); exists {
				emailStr, _ = em.(string)
			}
			if u, ensureErr := userSvc.EnsureActiveUser(c.Request.Context(), authID, emailStr); ensureErr == nil && u != nil {
				user = u
			} else {
				log.Printf("[LoadUser Warning] User could not be created/found for authID %s: %v", authID, ensureErr)
			}
		}
		if user != nil {
			if user.Status != "active" {
				_ = userSvc.ApproveUser(c.Request.Context(), user.ID)
				user.Status = "active"
			}
			userAuthCacheMu.Lock()
			userAuthCache[authID.String()] = cachedUserItem{
				user:      user,
				expiresAt: time.Now().Add(60 * time.Second),
			}
			userAuthCacheMu.Unlock()

			// ฝังข้อมูลลง Context เพื่อให้ Middleware หรือ Handler ถัดไปใช้งานได้
			c.Set(middleware.ContextKeyUserID, user.ID)
			c.Set(middleware.ContextKeyRole, user.Role)
			c.Set(middleware.ContextKeyStatus, user.Status)
			c.Set(middleware.ContextKeyUser, user)
			c.Set("user_fullname", user.FullName())
		}

		c.Next()
	}
}
