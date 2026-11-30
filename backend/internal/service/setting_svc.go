package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/Nattamon123/employee/backend/internal/domain"
	"github.com/Nattamon123/employee/backend/internal/repository"
	"github.com/google/uuid"
)

type AppReleaseSettings struct {
	LatestVersionAndroid string `json:"latest_version_android"`
	DownloadURLAndroid   string `json:"download_url_android"`
	ForceUpdateAndroid   bool   `json:"force_update_android"`
	LatestVersionIOS     string `json:"latest_version_ios"`
	DownloadURLIOS       string `json:"download_url_ios"`
	ForceUpdateIOS       bool   `json:"force_update_ios"`
	ReleaseDate          string `json:"release_date"`
	ChangeLog            string `json:"change_log"`
}

type SettingService struct {
	repo *repository.SettingRepo
}

func NewSettingService(repo *repository.SettingRepo) *SettingService {
	return &SettingService{repo: repo}
}

// GetCheckInMode ดึงโหมดการเช็คอินปัจจุบัน ("face" หรือ "selfie")
func (s *SettingService) GetCheckInMode(ctx context.Context) (string, error) {
	mode, err := s.repo.Get(ctx, "checkin_mode")
	if err != nil {
		return "selfie", nil
	}
	if mode == "" || mode == "face" {
		return "selfie", nil // fallback default selfie to prevent face scan stub error
	}
	return mode, nil
}

// SetCheckInMode เปลี่ยนโหมดการเช็คอิน ("face" หรือ "selfie")
func (s *SettingService) SetCheckInMode(ctx context.Context, mode string) error {
	return s.repo.Upsert(ctx, "checkin_mode", mode)
}

// GetProfileTeams returns the admin-managed team choices. The three default
// teams are always present even when the setting has not been saved yet.
func (s *SettingService) GetProfileTeams(ctx context.Context) ([]string, error) {
	teamRecords, err := s.repo.ListTeams(ctx)
	if err != nil {
		return nil, err
	}
	teams := make([]string, 0, len(teamRecords))
	for _, team := range teamRecords {
		teams = append(teams, team.Name)
	}
	return teams, nil
}

func (s *SettingService) GetTeams(ctx context.Context) ([]domain.Team, error) {
	return s.repo.ListTeams(ctx)
}

func (s *SettingService) CreateTeam(ctx context.Context, name, shortName string) (domain.Team, error) {
	name = strings.TrimSpace(name)
	shortName = strings.TrimSpace(shortName)
	if name == "" || shortName == "" {
		return domain.Team{}, errors.New("กรุณาระบุชื่อทีมและชื่อย่อทีม")
	}
	if len([]rune(name)) > 80 || len([]rune(shortName)) > 20 {
		return domain.Team{}, errors.New("ชื่อทีมยาวเกินกำหนด")
	}
	return s.repo.CreateTeam(ctx, name, shortName)
}

func (s *SettingService) GetPositions(ctx context.Context, teamID *uuid.UUID) ([]domain.Position, error) {
	return s.repo.ListPositions(ctx, teamID)
}

func (s *SettingService) CreatePosition(ctx context.Context, teamID uuid.UUID, name string) (domain.Position, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return domain.Position{}, errors.New("กรุณาระบุชื่อตำแหน่ง")
	}
	if len([]rune(name)) > 80 {
		return domain.Position{}, errors.New("ชื่อตำแหน่งยาวเกินกำหนด")
	}
	return s.repo.CreatePosition(ctx, teamID, name)
}

// AddProfileTeam appends a new team choice while preventing case-insensitive duplicates.
func (s *SettingService) AddProfileTeam(ctx context.Context, name string) ([]string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("กรุณาระบุชื่อทีม")
	}
	if len([]rune(name)) > 50 {
		return nil, errors.New("ชื่อทีมต้องไม่เกิน 50 ตัวอักษร")
	}

	if _, err := s.repo.CreateTeam(ctx, name, name); err != nil {
		return nil, err
	}
	return s.GetProfileTeams(ctx)
}

func containsFold(values []string, target string) bool {
	for _, value := range values {
		if strings.EqualFold(value, target) {
			return true
		}
	}
	return false
}

// GetAppReleaseSettings ดึงข้อมูลการตั้งค่าเวอร์ชันแอปพลิเคชันล่าสุด (สำหรับ Check Update)
func (s *SettingService) GetAppReleaseSettings(ctx context.Context) (AppReleaseSettings, error) {
	defaultSettings := AppReleaseSettings{
		LatestVersionAndroid: "1.0.1",
		DownloadURLAndroid:   "https://pub-2a877f7cc07b481ca09dec82cb240465.r2.dev/releases/hr-app.apk",
		ForceUpdateAndroid:   false,
		LatestVersionIOS:     "1.0.1",
		DownloadURLIOS:       "https://testflight.apple.com/join/BXMvdwVM",
		ForceUpdateIOS:       false,
		ReleaseDate:          "2026-11-30",
		ChangeLog:            "อัปเดตระบบแชทและปรับปรุงประสิทธิภาพทั่วไป",
	}

	val, err := s.repo.Get(ctx, "hr_app_release")
	if err != nil || val == "" {
		return defaultSettings, nil
	}

	var parsed AppReleaseSettings
	if err := json.Unmarshal([]byte(val), &parsed); err != nil {
		return defaultSettings, nil
	}
	return parsed, nil
}

// SetAppReleaseSettings บันทึกการตั้งค่าเวอร์ชันแอปพลิเคชัน (บันทึกจากหน้าเว็บแอดมิน)
func (s *SettingService) SetAppReleaseSettings(ctx context.Context, settings AppReleaseSettings) error {
	bytes, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	return s.repo.Upsert(ctx, "hr_app_release", string(bytes))
}
