-- AlterTable
ALTER TABLE "dishes" ADD COLUMN     "spice_score" INTEGER NOT NULL DEFAULT 2,
ALTER COLUMN "category" DROP NOT NULL;

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "close_time" TEXT,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "open_hours" TEXT,
ADD COLUMN     "open_time" TEXT,
ADD COLUMN     "price_band" INTEGER,
ALTER COLUMN "locality" DROP NOT NULL,
ALTER COLUMN "address" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "dishes_spice_score_idx" ON "dishes"("spice_score");

-- CreateIndex
CREATE INDEX "restaurants_city_is_open_idx" ON "restaurants"("city", "is_open");

-- CreateIndex
CREATE INDEX "restaurants_price_band_idx" ON "restaurants"("price_band");

