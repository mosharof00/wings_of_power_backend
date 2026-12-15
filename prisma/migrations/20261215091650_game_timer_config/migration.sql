-- AlterTable
ALTER TABLE "GameMatch" ADD COLUMN     "timer_age_group" "AgeGroup",
ADD COLUMN     "timers_json" JSONB;

-- CreateTable
CREATE TABLE "GameTimerConfig" (
    "school_id" TEXT NOT NULL,
    "age_group" "AgeGroup" NOT NULL,
    "buzz_seconds" INTEGER NOT NULL,
    "answer_seconds" INTEGER NOT NULL,
    "steal_seconds" INTEGER NOT NULL,
    "defense_seconds" INTEGER NOT NULL,
    "final_vote_seconds" INTEGER NOT NULL,
    "shootout_seconds" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GameTimerConfig_pkey" PRIMARY KEY ("school_id","age_group")
);

-- AddForeignKey
ALTER TABLE "GameTimerConfig" ADD CONSTRAINT "GameTimerConfig_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
