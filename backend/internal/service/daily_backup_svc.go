package service

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
)

const (
	dailyBackupPrefix        = "employee/"
	dailyBackupRetentionDays = 30
)

var dailyBackupKeyPattern = regexp.MustCompile(`^employee/full-system-backup-.*\.json\.gz$`)

// DailyBackupResult summarizes a compressed daily backup run.
type DailyBackupResult struct {
	Key             string `json:"key"`
	RawBytes        int    `json:"raw_bytes"`
	CompressedBytes int    `json:"compressed_bytes"`
	DeletedOldCount int    `json:"deleted_old_count"`
	TableCount      int    `json:"table_count"`
}

// DailyBackupService exports all core HR tables as gzipped JSON to private R2 storage.
type DailyBackupService struct {
	db      *sqlx.DB
	storage *StorageService
}

func NewDailyBackupService(db *sqlx.DB, storage *StorageService) *DailyBackupService {
	return &DailyBackupService{db: db, storage: storage}
}

func (s *DailyBackupService) Run(ctx context.Context) (*DailyBackupResult, error) {
	if s == nil || s.db == nil || s.storage == nil {
		return nil, fmt.Errorf("daily backup service is not initialized")
	}

	tablesData := make(map[string]json.RawMessage, len(backupTables))
	for _, tableName := range backupTables {
		if strings.Contains(tableName, `"`) {
			return nil, fmt.Errorf("invalid table name: %s", tableName)
		}
		var rawJSON []byte
		query := fmt.Sprintf(`SELECT COALESCE(json_agg(t), '[]'::json) FROM "%s" t`, tableName)
		if err := s.db.QueryRowContext(ctx, query).Scan(&rawJSON); err != nil {
			return nil, fmt.Errorf("export table %s failed: %w", tableName, err)
		}
		if len(rawJSON) == 0 {
			rawJSON = []byte("[]")
		}
		tablesData[tableName] = json.RawMessage(rawJSON)
	}

	payload := struct {
		Timestamp string                     `json:"timestamp"`
		Tables    map[string]json.RawMessage `json:"tables"`
	}{
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Tables:    tablesData,
	}

	jsonBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal backup json failed: %w", err)
	}

	var gzBuf bytes.Buffer
	gzWriter, err := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression)
	if err != nil {
		return nil, fmt.Errorf("create gzip writer failed: %w", err)
	}
	if _, err := gzWriter.Write(jsonBytes); err != nil {
		_ = gzWriter.Close()
		return nil, fmt.Errorf("gzip write failed: %w", err)
	}
	if err := gzWriter.Close(); err != nil {
		return nil, fmt.Errorf("gzip close failed: %w", err)
	}

	bangkokLoc := time.FixedZone("Asia/Bangkok", 7*60*60)
	nowTH := time.Now().In(bangkokLoc)
	objectKey := fmt.Sprintf(
		"%sfull-system-backup-%s.json.gz",
		dailyBackupPrefix,
		nowTH.Format("2006-01-02-15-04-05"),
	)

	if err := s.storage.UploadObject(ctx, bytes.NewReader(gzBuf.Bytes()), objectKey, "application/gzip"); err != nil {
		return nil, fmt.Errorf("upload backup to R2 failed: %w", err)
	}

	deletedCount, err := s.cleanupOldBackups(ctx)
	if err != nil {
		return nil, fmt.Errorf("backup uploaded (%s) but cleanup failed: %w", objectKey, err)
	}

	return &DailyBackupResult{
		Key:             objectKey,
		RawBytes:        len(jsonBytes),
		CompressedBytes: gzBuf.Len(),
		DeletedOldCount: deletedCount,
		TableCount:      len(backupTables),
	}, nil
}

func (s *DailyBackupService) cleanupOldBackups(ctx context.Context) (int, error) {
	objects, err := s.storage.ListObjects(ctx, dailyBackupPrefix)
	if err != nil {
		return 0, err
	}

	cutoff := time.Now().Add(-dailyBackupRetentionDays * 24 * time.Hour)
	deleted := 0
	for _, obj := range objects {
		if !dailyBackupKeyPattern.MatchString(obj.Key) {
			continue
		}
		if obj.LastModified.IsZero() || !obj.LastModified.Before(cutoff) {
			continue
		}
		if err := s.storage.DeleteObject(ctx, obj.Key); err != nil {
			return deleted, err
		}
		deleted++
	}
	return deleted, nil
}
