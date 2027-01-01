package hub

import (
	"context"
	"errors"
	"time"
)

type Outcome struct {
	SessionID  string `json:"session_id"`
	Kind       string `json:"kind"`
	SubjectID  string `json:"subject_id"`
	Result     string `json:"result"`
	ResourceID string `json:"resource_id,omitempty"`
	Mode       Mode   `json:"mode,omitempty"`
	Action     string `json:"action,omitempty"`
}

func (o Outcome) Validate() error {
	if !ValidID(o.SessionID) || !ValidID(o.SubjectID) {
		return errors.New("invalid outcome identity")
	}
	switch o.Kind {
	case "session":
		if o.SubjectID != o.SessionID || o.Result != "stopped" || o.ResourceID != "" || o.Mode != "" || o.Action != "" {
			return errors.New("invalid session outcome")
		}
	case "directory":
		if !ValidID(o.ResourceID) || (o.Mode != ReadOnly && o.Mode != ReadWrite) || (o.Result != "mounted" && o.Result != "removed") || o.Action != "" {
			return errors.New("invalid mount outcome")
		}
	case "command":
		if !ValidID(o.ResourceID) || o.Action != "fixture-stat" || (o.Result != "completed" && o.Result != "failed") || o.Mode != "" {
			return errors.New("invalid command outcome")
		}
	default:
		return errors.New("invalid outcome kind")
	}
	return nil
}

type OutcomeReply struct {
	Base
	SessionID  string `json:"session_id"`
	Kind       string `json:"kind"`
	SubjectID  string `json:"subject_id"`
	Result     string `json:"result"`
	RecordedAt int64  `json:"recorded_at"`
}

func (c Client) Report(ctx context.Context, o Outcome) error {
	if e := o.Validate(); e != nil {
		return e
	}
	fields := map[string]any{"session_id": o.SessionID, "kind": o.Kind, "subject_id": o.SubjectID, "result": o.Result}
	if o.ResourceID != "" {
		fields["resource_id"] = o.ResourceID
	}
	if o.Mode != "" {
		fields["mode"] = o.Mode
	}
	if o.Action != "" {
		fields["action"] = o.Action
	}
	var r OutcomeReply
	if e := c.call(ctx, "outcome", fields, &r); e != nil {
		return e
	}
	if r.Status != "recorded" || r.SessionID != o.SessionID || r.Kind != o.Kind || r.SubjectID != o.SubjectID || r.Result != o.Result || r.RecordedAt <= 0 || r.RecordedAt > c.now().Add(30*time.Second).UnixMilli() {
		return errors.New("invalid signed outcome acknowledgment")
	}
	return nil
}
