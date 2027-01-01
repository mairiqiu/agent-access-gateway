package wire

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

const MaxFrame = 65536

type Frame struct {
	Kind byte
	Data []byte
}

func ReadFrame(r io.Reader) (Frame, error) {
	var h [5]byte
	if _, e := io.ReadFull(r, h[:]); e != nil {
		return Frame{}, e
	}
	n := binary.BigEndian.Uint32(h[1:])
	if n > MaxFrame {
		return Frame{}, errors.New("frame too large")
	}
	b := make([]byte, n)
	_, e := io.ReadFull(r, b)
	return Frame{h[0], b}, e
}

type Writer struct {
	mu sync.Mutex
	W  io.Writer
}

func (w *Writer) Send(k byte, b []byte) error {
	if len(b) > MaxFrame {
		return errors.New("frame too large")
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	var h [5]byte
	h[0] = k
	binary.BigEndian.PutUint32(h[1:], uint32(len(b)))
	if n, e := w.W.Write(h[:]); e != nil || n != len(h) {
		if e == nil {
			e = io.ErrShortWrite
		}
		return e
	}
	n, e := w.W.Write(b)
	if e == nil && n != len(b) {
		e = io.ErrShortWrite
	}
	return e
}
func (w *Writer) JSON(k byte, v any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	return w.Send(k, b)
}

type Adapter struct {
	W    *Writer
	Kind byte
}

func (a Adapter) Write(b []byte) (int, error) {
	n := len(b)
	for len(b) > 0 {
		x := len(b)
		if x > MaxFrame {
			x = MaxFrame
		}
		if e := a.W.Send(a.Kind, b[:x]); e != nil {
			return 0, e
		}
		b = b[x:]
	}
	return n, nil
}
func ReadJSON(r io.Reader, v any, max int) error {
	br := bufio.NewReaderSize(r, max+1)
	b, e := br.ReadSlice('\n')
	if e != nil || len(b) > max {
		return errors.New("invalid JSON message length")
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if e := d.Decode(v); e != nil {
		return e
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}
func WriteJSON(w io.Writer, v any) error { return json.NewEncoder(w).Encode(v) }

type EntryRequest struct {
	Token   string `json:"token"`
	Command string `json:"command"`
}
type AdminRequest struct {
	Kind string `json:"kind"`
	User string `json:"user,omitempty"`
	Type string `json:"type,omitempty"`
	Key  string `json:"key,omitempty"`
}
type Reply struct {
	OK   bool   `json:"ok"`
	Text string `json:"text,omitempty"`
}
type GuestRequest struct {
	Kind     string `json:"kind"`
	Resource string `json:"resource_id,omitempty"`
	Mode     string `json:"mode,omitempty"`
	TTL      int    `json:"ttl_seconds,omitempty"`
	Request  string `json:"request_id,omitempty"`
}
