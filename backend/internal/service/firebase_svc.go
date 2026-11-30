package service

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"

	firebase "firebase.google.com/go/v4"
	"firebase.google.com/go/v4/messaging"
	"google.golang.org/api/option"
)

type FirebaseService struct {
	app    *firebase.App
	client *messaging.Client
}

func NewFirebaseService() *FirebaseService {
	var opt option.ClientOption

	// 1. ตรวจสอบจาก Environment Variable ที่เป็น JSON String โดยตรง
	rawJSON := os.Getenv("FIREBASE_CREDENTIALS_JSON")
	if rawJSON == "" {
		rawJSON = os.Getenv("FIREBASE_SERVICE_ACCOUNT_JSON")
	}

	if strings.HasPrefix(strings.TrimSpace(rawJSON), "{") {
		opt = option.WithCredentialsJSON([]byte(rawJSON))
		log.Printf("[Firebase] Initializing with credentials from environment JSON string")
	} else {
		// 2. ตรวจสอบจาก File Path
		credPath := rawJSON
		if credPath == "" {
			credPath = "firebase-service-account.json"
		}

		if _, err := os.Stat(credPath); os.IsNotExist(err) {
			log.Printf("[Firebase] Warning: %s not found. Push notifications will run in mock/dry-run mode.", credPath)
			return &FirebaseService{}
		}

		opt = option.WithCredentialsFile(credPath)
		log.Printf("[Firebase] Initializing with credentials from %s", credPath)
	}

	app, err := firebase.NewApp(context.Background(), nil, opt)
	if err != nil {
		log.Printf("[Firebase] Error initializing Firebase app: %v. Running in mock mode.", err)
		return &FirebaseService{}
	}

	client, err := app.Messaging(context.Background())
	if err != nil {
		log.Printf("[Firebase] Error initializing FCM client: %v. Running in mock mode.", err)
		return &FirebaseService{}
	}

	log.Printf("[Firebase] Initialized successfully and ready to send push notifications.")
	return &FirebaseService{
		app:    app,
		client: client,
	}
}

func (s *FirebaseService) IsLive() bool {
	return s.client != nil
}

func (s *FirebaseService) SendNotification(ctx context.Context, fcmToken string, title, body string, data map[string]string) error {
	trimmedToken := strings.TrimSpace(fcmToken)
	if trimmedToken == "" {
		return nil
	}
	if s.client == nil {
		log.Printf("[Firebase Mock] Sending push notification (Token: %s, Title: %s, Body: %s, Data: %v)", trimmedToken, title, body, data)
		return nil
	}

	message := &messaging.Message{
		Token: trimmedToken,
		Data:  data,
		Notification: &messaging.Notification{
			Title: title,
			Body:  body,
		},
		Android: &messaging.AndroidConfig{
			Priority: "high",
			Notification: &messaging.AndroidNotification{
				Sound:     "custom_notification",
				ChannelID: "clock_in_tps_notifications_v2",
			},
		},
		APNS: &messaging.APNSConfig{
			Headers: map[string]string{
				"apns-push-type": "alert",
				"apns-priority":  "10",
			},
			Payload: &messaging.APNSPayload{
				Aps: &messaging.Aps{
					Sound:            "custom_notification.caf",
					ContentAvailable: true,
					Badge:            intPtr(1),
				},
			},
		},
	}

	response, err := s.client.Send(ctx, message)
	if err != nil {
		return fmt.Errorf("failed to send push notification: %w", err)
	}

	log.Printf("[Firebase] Successfully sent push notification: %s", response)
	return nil
}

// SendMulticast ส่ง push notification ไปยังหลาย token พร้อมกันในรอบเดียว
func (s *FirebaseService) SendMulticast(ctx context.Context, fcmTokens []string, title, body string, data map[string]string) (int, error) {
	var validTokens []string
	for _, t := range fcmTokens {
		trimmed := strings.TrimSpace(t)
		if trimmed != "" {
			validTokens = append(validTokens, trimmed)
		}
	}

	if len(validTokens) == 0 {
		return 0, nil
	}

	if s.client == nil {
		log.Printf("[Firebase Mock] Multicast push to %d devices (Title: %s, Body: %s)", len(validTokens), title, body)
		return len(validTokens), nil
	}

	message := &messaging.MulticastMessage{
		Tokens: validTokens,
		Data:   data,
		Notification: &messaging.Notification{
			Title: title,
			Body:  body,
		},
		Android: &messaging.AndroidConfig{
			Priority: "high",
			Notification: &messaging.AndroidNotification{
				Sound:     "custom_notification",
				ChannelID: "clock_in_tps_notifications_v2",
			},
		},
		APNS: &messaging.APNSConfig{
			Headers: map[string]string{
				"apns-push-type": "alert",
				"apns-priority":  "10",
			},
			Payload: &messaging.APNSPayload{
				Aps: &messaging.Aps{
					Sound:            "custom_notification.caf",
					ContentAvailable: true,
					Badge:            intPtr(1),
				},
			},
		},
	}

	br, err := s.client.SendEachForMulticast(ctx, message)
	if err != nil {
		return 0, fmt.Errorf("failed to send multicast push: %w", err)
	}

	log.Printf("[Firebase] Multicast result: %d success, %d failure", br.SuccessCount, br.FailureCount)
	return br.SuccessCount, nil
}

func intPtr(i int) *int {
	return &i
}
