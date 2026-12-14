# SlotSafe

A booking system for small clinics and salons built with Next.js (App Router), TypeScript, Tailwind CSS, and Prisma + PostgreSQL (Neon).

## Local Setup

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env.local` and fill in your Neon Postgres connection string:

   ```bash
   cp .env.example .env.local
   ```

3. **Run database migrations**

   ```bash
   npx prisma migrate dev
   ```

4. **Start the development server**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) in your browser, or test the health endpoint at [http://localhost:3000/api/health](http://localhost:3000/api/health).
