-- Why our staff finished an order without the photo of the rider
ALTER TABLE "orders" ADD COLUMN "no_proof_reason" TEXT;
