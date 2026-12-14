# SlotSafe Agent Rules

Read this file at the start of every task.

- **Stack ONLY**: Next.js (App Router) + TypeScript + Tailwind, Prisma + PostgreSQL (Neon), Redis (Upstash), Server-Sent Events, Vercel AI SDK, Zod, Vitest, k6. Do not add other libraries without asking.
- **Current stable versions & docs**: Use current stable versions and follow the current official setup docs. If any API is deprecated, tell the user.
- **Secrets & environment**: Never hard-code secrets. Read them from environment variables. Keep `.env.example` updated with placeholder values. Never commit `.env.local` and never print, log, or echo its contents.
- **Small steps & commits**: Work in small steps and make small conventional commits (`feat:`, `fix:`, `test:`, `docs:`). Do not push or deploy unless asked.
- **Always deployable**: Keep the app deployable at every step.
- **Task summary**: After each task, give a short summary: what was built, which files changed, how to run it, and how to verify it.
- **Validation & error handling**: Validate all input with Zod. Handle errors clearly.
- **Code style**: Keep code simple for a React/TypeScript beginner and add short comments explaining non-obvious parts.
