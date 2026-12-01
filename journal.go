package main

import (
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
)

// runnerJournal records the runners this host registered on GitHub, one file
// per runner, until they're gone. After a crash or power loss, the next start
// removes the ones that are still registered.
type runnerJournal struct {
	dir    string
	logger *slog.Logger
}

type journalEntry struct {
	Name string `json:"name"`
	ID   int64  `json:"id"`
}

func (j *runnerJournal) path(name string) string {
	return filepath.Join(j.dir, name+".json")
}

func (j *runnerJournal) add(name string, id int64) error {
	if j == nil {
		return nil
	}
	data, err := json.Marshal(journalEntry{Name: name, ID: id})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(j.dir, 0o700); err != nil {
		return err
	}
	// Written to a temporary file and renamed, so a crash leaves either a
	// complete record or none.
	tmp := j.path(name) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, j.path(name))
}

func (j *runnerJournal) remove(name string) {
	if j == nil {
		return
	}
	if err := os.Remove(j.path(name)); err != nil && !errors.Is(err, os.ErrNotExist) {
		j.logger.Error("Failed to remove runner record", slog.String("name", name), slog.String("error", err.Error()))
	}
}

func (j *runnerJournal) entries() ([]journalEntry, error) {
	files, err := os.ReadDir(j.dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	var entries []journalEntry
	for _, f := range files {
		if f.IsDir() || !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(j.dir, f.Name()))
		if errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return nil, err
		}
		var e journalEntry
		if err := json.Unmarshal(data, &e); err != nil || e.Name == "" {
			j.logger.Warn("Ignoring an unreadable runner record", slog.String("file", f.Name()))
			continue
		}
		entries = append(entries, e)
	}
	return entries, nil
}
