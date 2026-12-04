CREATE TABLE "RevokedStaffToken" (
    "digest" TEXT PRIMARY KEY,
    "expiresAt" TIMESTAMP(3) NOT NULL
);

CREATE INDEX "RevokedStaffToken_expiresAt_idx" ON "RevokedStaffToken"("expiresAt");
