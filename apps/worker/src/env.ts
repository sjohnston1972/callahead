// Everything the Worker gets from wrangler.toml and secrets.
export interface Env {
  // Settings (all text; see wrangler.toml)
  APP_HOST: string
  MAIL_FROM: string
  /** 'true' lets the accounts in REAL_CALLS_USER_IDS ring real restaurants. */
  REAL_CALLS_ENABLED: string
  /** Account IDs, with commas between them. Empty: nobody. */
  REAL_CALLS_USER_IDS: string
  /** 'true' lets visitors with the access code have the website demo ring their own phone. */
  DEMO_CALLS_ENABLED: string
  /** 'true' lets people book a table in the call. */
  BOOKINGS_ENABLED: string
  DEV_TOOLS_ENABLED: string
  CALL_MODEL: string
  /** Talks to staff from the diner's yes onwards. Slower than CALL_MODEL, but it does not decide for the diner. */
  BOOKING_MODEL: string
  OFFLINE_MODEL: string
  SUPPORTED_LANGUAGES: string
  USER_CALLS_PER_DAY: string
  USER_CALLS_PER_MONTH: string
  GLOBAL_CALLS_PER_DAY: string
  DEMO_CALLS_PER_NUMBER_PER_DAY: string
  DEMO_CALLS_PER_DAY: string
  /** Between these two moments (UTC), the demo limits are the two below. */
  JUDGING_STARTS: string
  JUDGING_ENDS: string
  JUDGING_CALLS_PER_NUMBER_PER_DAY: string
  JUDGING_CALLS_PER_DAY: string
  /** How many of the demo calls above may be people who ring us. The rest is kept for the website demo. */
  PHONE_IN_CALLS_PER_DAY: string
  PHONE_IN_CALLS_PER_NUMBER_PER_DAY: string
  /** 'true' answers people who ring our number with the demo. Otherwise they hear that it is closed. */
  PHONE_IN_ENABLED: string
  MAX_CALL_SECONDS: string
  CAPTION_RETENTION_DAYS: string

  // Secrets
  TWILIO_ACCOUNT_SID: string
  TWILIO_AUTH_TOKEN: string
  TWILIO_FROM_NUMBER: string
  /** Optional. Phones in the UK see this number when we ring them. */
  TWILIO_UK_FROM_NUMBER?: string
  ANTHROPIC_API_KEY: string
  GOOGLE_PLACES_API_KEY: string
  RESEND_API_KEY: string
  /** Where new error reports from diners are emailed. No email when not set. */
  REPORTS_EMAIL?: string
  SESSION_SECRET: string
  DEMO_ACCESS_CODE: string
  /** Unlocks /dev routes, which can only ring DEV_CALL_NUMBER. */
  DEV_TOOLS_KEY?: string
  /** Our own phone: for the /dev routes and the test restaurant. */
  DEV_CALL_NUMBER?: string
  /** The Twilio application that plays the restaurant in tests, such as AP123. Not a secret. */
  DEV_ROBOT_APP?: string
  /** IDs of the two accounts that see the test restaurant: one rings our phone, the other the robot. Not secret. */
  TEST_USER_ID?: string
  TEST_ROBOT_USER_ID?: string

  // Cloudflare resources
  ASSETS: Fetcher
  DB: D1Database
  CALL_SESSION: DurableObjectNamespace
}
