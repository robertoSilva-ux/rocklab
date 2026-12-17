-- CreateTable
CREATE TABLE "LyricRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "songId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "linesJson" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LyricRevision_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "LyricRevision_songId_idx" ON "LyricRevision"("songId");

-- CreateIndex
CREATE UNIQUE INDEX "LyricRevision_songId_version_key" ON "LyricRevision"("songId", "version");
