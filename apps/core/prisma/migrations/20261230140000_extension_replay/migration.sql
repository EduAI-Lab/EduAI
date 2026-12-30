-- Replay data expires independently of the durable idempotency reservation.
CREATE TABLE "extension_transaction_result" (
  "transactionId" TEXT PRIMARY KEY,
  "ciphertext" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "extension_transaction_result_transactionId_fkey" FOREIGN KEY ("transactionId")
    REFERENCES "extension_transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "extension_transaction_result_expiresAt_idx" ON "extension_transaction_result"("expiresAt");
