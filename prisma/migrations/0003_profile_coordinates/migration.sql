-- AlterTable
ALTER TABLE "user_profiles" ADD COLUMN     "latitude" DECIMAL(9,6),
ADD COLUMN     "longitude" DECIMAL(9,6),
ALTER COLUMN "address" DROP NOT NULL;

