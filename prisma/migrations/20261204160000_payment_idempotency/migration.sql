ALTER TABLE "Payment" ADD COLUMN "idempotencyKey" UUID;

CREATE UNIQUE INDEX "Payment_billId_idempotencyKey_key"
    ON "Payment"("billId", "idempotencyKey");
