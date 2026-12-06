# Code Review – 2026-06-04

Automatisierte Code-Prüfung von `main` (Commit `41510fd6`). GitHub Issues sind im
Repository deaktiviert, daher werden die Befunde hier dokumentiert.

## Zusammenfassung

| Kategorie | Ergebnis |
|-----------|----------|
| ESLint | 0 Errors, **210 Warnings** |
| npm audit | **11 Schwachstellen** (5 high, 6 moderate) |
| Tests | 1945 passed, **16 Test-Dateien fehlgeschlagen** (fehlende Prisma-Clients) |
| Build | **schlägt fehl** (fehlende generierte Prisma-Clients) |

## 1. Sicherheitslücken (npm audit)

### High

| Paket | Problem | Via |
|-------|---------|-----|
| `effect` (<=3.22.0) | ReDoS in Schema.TemplateLiteral regex | `prisma` / `@prisma/config` |
| `zod` (<4.6.6) | Memory exhaustion bei oversized collections – **kein Fix verfügbar** | `@shadcn/ui` |

### Moderate

| Paket | Problem | Via |
|-------|---------|-----|
| `glob` (<=14.0.5) | Absolute `ignore`-Patterns bei Pfaden mit Braces umgehbar | `exceljs` |

**Empfehlung:** `zod`-Lücke dokumentieren und `@shadcn/ui` beobachten; `effect`/`prisma` auf Fix warten.

## 2. ESLint Warnings (210 gesamt)

| Regel | Anzahl | Hotspots |
|-------|--------|----------|
| `@next/next/no-img-element` | 112 | 56 Dateien, u.a. `PhotoGallery`, `landing/*`, `ui/photo-attachments` |
| `react-hooks/exhaustive-deps` | 96 | `FeedModal`, `SleepModal`, `src/context/family.tsx`, `Calendar`, `Timeline` |
| `@next/next/no-location-assign-relative-destination` | 30 | `ui/account-button`, `ui/side-nav`, mehrere `app/`-Seiten |
| `prefer-const` | 30 | `modals/changelog`, `modals/privacy-policy`, `modals/terms-of-use`, API-Routen |
| `no-var` | 9 | `src/utils/nursery/settings.ts` (Zeilen 157–244) |
| `@next/next/no-page-custom-font` | 4 | `app/(marketing)/features`, `app/(marketing)/pricing` |
| `no-console` (unused disable) | 2 | `scripts/*` |

**Empfehlung:** `no-var` in `nursery/settings.ts` ist schnell gefixt (9 Stellen).
Die `exhaustive-deps`-Warnings sollten einzeln geprüft werden – teils berechtigt
(z.B. bewusste Auslassung), teils echte Bug-Risiken.

## 3. Build & Tests

- `npm run build` und 16 Test-Dateien schlagen fehl mit:
  `Cannot find module '.prisma/client/default'` bzw. `.prisma/log-client`
- Ursache: Prisma-Clients müssen vor Build/Test generiert werden
  (`npm run prisma:generate` + `npm run prisma:generate:log`)
- **Empfehlung:** CI- und Dev-Doku sollte `prisma:generate` als Pflicht-Schritt vor
  `build`/`test` dokumentieren.

## 4. Code-Qualität

- **25 `console.log`** in `src/lib/notifications/client.ts` (Service-Worker-Debug-Logs
  im Produktivcode) sowie in `src/lib/email/smtp.ts`, `sendgrid.ts`, `smtp2go.ts`
- Zahlreiche `any`-Typen in `Timeline/utils.tsx`, `Calendar/index.tsx`,
  `BabyQuickInfo`, `useQuickActions.ts`, `notifications/activityHook.ts`

## Nächste Schritte

1. `no-var` in `src/utils/nursery/settings.ts` fixen
2. Prisma-Generate als Pflicht-Schritt in Doku/CI aufnehmen
3. `console.log`-Debug-Ausgaben in `notifications/client.ts` entfernen oder hinter Log-Level gated
4. `exhaustive-deps`-Warnings triagieren
5. Sicherheitslücken beobachten (`zod` hat aktuell keinen Fix)
