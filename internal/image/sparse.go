package image

import (
	"bytes"
	"os"
)

const sparseBlock = 4096

var zeroBlock [sparseBlock]byte

// sparseWriter writes a file sequentially but skips blocks of zeros, leaving
// holes. A decompressed root file system is mostly free space, so this keeps
// it from taking its full size on disk.
type sparseWriter struct {
	f      *os.File
	offset int64
}

func (w *sparseWriter) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		// Chunks end on block boundaries, so holes stay block-aligned.
		size := min(len(p), sparseBlock-int(w.offset%sparseBlock))
		chunk := p[:size]
		if !bytes.Equal(chunk, zeroBlock[:size]) {
			if _, err := w.f.WriteAt(chunk, w.offset); err != nil {
				return n - len(p), err
			}
		}
		w.offset += int64(size)
		p = p[size:]
	}
	return n, nil
}

// Close sets the file's size, which a trailing hole doesn't, and closes it.
func (w *sparseWriter) Close() error {
	if err := w.f.Truncate(w.offset); err != nil {
		w.f.Close()
		return err
	}
	return w.f.Close()
}
