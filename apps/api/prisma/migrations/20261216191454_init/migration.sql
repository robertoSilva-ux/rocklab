-- CreateTable
CREATE TABLE "Song" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceType" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "durationSec" REAL,
    "thumbnailPath" TEXT,
    "status" TEXT NOT NULL DEFAULT 'imported',
    "tuning" TEXT NOT NULL DEFAULT 'EADGBE',
    "capo" INTEGER NOT NULL DEFAULT 0,
    "offsetMs" INTEGER NOT NULL DEFAULT 0,
    "currentTranscriptionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Song_currentTranscriptionId_fkey" FOREIGN KEY ("currentTranscriptionId") REFERENCES "Transcription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "songId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "bytes" INTEGER,
    "durationSec" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Asset_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "songId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "engine" TEXT,
    "engineVersion" TEXT,
    "paramsJson" TEXT,
    "errorCode" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Job_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Transcription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "songId" TEXT NOT NULL,
    "parentId" TEXT,
    "version" INTEGER NOT NULL,
    "instrument" TEXT NOT NULL DEFAULT 'GUITAR',
    "engine" TEXT NOT NULL,
    "engineVersion" TEXT,
    "model" TEXT,
    "tuning" TEXT NOT NULL DEFAULT 'EADGBE',
    "capo" INTEGER NOT NULL DEFAULT 0,
    "timeSignature" TEXT NOT NULL DEFAULT '4/4',
    "bpm" REAL,
    "bpmMapJson" TEXT,
    "beatsJson" TEXT,
    "keyRoot" TEXT,
    "keyMode" TEXT,
    "keyCorrelation" REAL,
    "overallConfidence" REAL,
    "paramsJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Transcription_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Transcription_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Transcription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NoteEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "transcriptionId" TEXT NOT NULL,
    "startTime" REAL NOT NULL,
    "endTime" REAL NOT NULL,
    "midiNote" INTEGER NOT NULL,
    "velocity" INTEGER,
    "confidence" REAL,
    "string" INTEGER,
    "fret" INTEGER,
    "technique" TEXT,
    "source" TEXT NOT NULL DEFAULT 'auto',
    CONSTRAINT "NoteEvent_transcriptionId_fkey" FOREIGN KEY ("transcriptionId") REFERENCES "Transcription" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ChordEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "transcriptionId" TEXT NOT NULL,
    "measure" INTEGER NOT NULL,
    "startTime" REAL NOT NULL,
    "endTime" REAL NOT NULL,
    "beat" REAL NOT NULL DEFAULT 4,
    "chordName" TEXT NOT NULL,
    "confidence" REAL,
    "source" TEXT NOT NULL DEFAULT 'auto',
    CONSTRAINT "ChordEvent_transcriptionId_fkey" FOREIGN KEY ("transcriptionId") REFERENCES "Transcription" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LyricLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "songId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "startTime" REAL NOT NULL,
    "endTime" REAL NOT NULL,
    "text" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "wordTimingsJson" TEXT,
    CONSTRAINT "LyricLine_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Song_sourceKey_key" ON "Song"("sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "Song_currentTranscriptionId_key" ON "Song"("currentTranscriptionId");

-- CreateIndex
CREATE INDEX "Asset_songId_idx" ON "Asset"("songId");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_songId_kind_key" ON "Asset"("songId", "kind");

-- CreateIndex
CREATE INDEX "Job_songId_step_status_idx" ON "Job"("songId", "step", "status");

-- CreateIndex
CREATE INDEX "Job_status_createdAt_idx" ON "Job"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Transcription_songId_idx" ON "Transcription"("songId");

-- CreateIndex
CREATE UNIQUE INDEX "Transcription_songId_version_key" ON "Transcription"("songId", "version");

-- CreateIndex
CREATE INDEX "NoteEvent_transcriptionId_startTime_idx" ON "NoteEvent"("transcriptionId", "startTime");

-- CreateIndex
CREATE INDEX "ChordEvent_transcriptionId_startTime_idx" ON "ChordEvent"("transcriptionId", "startTime");

-- CreateIndex
CREATE INDEX "LyricLine_songId_seq_idx" ON "LyricLine"("songId", "seq");
