-- CreateTable
CREATE TABLE "SystemCheck" (
    "id" SERIAL NOT NULL,
    "note" TEXT NOT NULL DEFAULT 'init',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemCheck_pkey" PRIMARY KEY ("id")
);
