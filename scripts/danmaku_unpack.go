// danmaku-unpack: decompress a saved Bilibili danmaku XML file.
//
// Usage: danmaku-unpack <input> <output>
// Supports raw DEFLATE (what B站 x/v1/dm/list.so returns), zlib and gzip.
// Built with -H=windowsgui so it never flashes a console window when mpv runs it.
package main

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"fmt"
	"io"
	"os"
)

type decoder struct {
	name string
	open func(io.Reader) (io.ReadCloser, error)
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: danmaku-unpack <input> <output>")
		os.Exit(2)
	}
	raw, err := os.ReadFile(os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	decoders := []decoder{
		{"gzip", func(r io.Reader) (io.ReadCloser, error) { return gzip.NewReader(r) }},
		{"zlib", func(r io.Reader) (io.ReadCloser, error) { return zlib.NewReader(r) }},
		{"deflate", func(r io.Reader) (io.ReadCloser, error) { return flate.NewReader(r), nil }},
	}
	// Prefer the likely format, but fall back to the others.
	if len(raw) >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
		decoders[0], decoders[2] = decoders[2], decoders[0]
	}
	if len(raw) >= 1 && raw[0] == 0x78 {
		decoders[0], decoders[1] = decoders[1], decoders[0]
	}

	var out []byte
	for _, dec := range decoders {
		r, err := dec.open(bytes.NewReader(raw))
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(r, 64<<20))
		r.Close()
		if readErr == nil && len(data) > 0 && bytes.Contains(data, []byte("<d ")) {
			out = data
			break
		}
	}
	if out == nil {
		fmt.Fprintln(os.Stderr, "not a supported compressed danmaku file")
		os.Exit(1)
	}
	if err := os.WriteFile(os.Args[2], out, 0644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
