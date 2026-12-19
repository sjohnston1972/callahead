# Contract changes

Each change to `packages/contract` is listed here with date, milestone, what changed and why.

| Date | Milestone | Change | Reason |
|---|---|---|---|
| 2026-12-19 | C0 | First version, from `Frontend.md` and SPEC section 12 | Start of project |
| 2026-12-19 | C0 | Captions add `originalLang` and `translationStatus` | SPEC 11.2 needs language switching and translation warnings |
| 2026-12-19 | C0 | `value: 'yes'` defined as "the diner's need is met" | "Are fryers shared?" answered "yes" must not count as a match |
| 2026-12-19 | C0 | `value` must be `unknown` unless `status` is `answered` | Enforces "never convert unknown into no" |
| 2026-12-19 | C0 | Optional `introduceAs` on start call | The agent's opening line in SPEC 11.4 depends on it |
| 2026-12-19 | C0 | Demo calls send `answerLang` instead of `spokenLang` | They are the same thing; one field avoids a mismatch |
| 2026-12-19 | D1 | Longest `cursor` raised from 1024 to 8192 characters | A real Google token was 848 characters, too long once encrypted |
| 2026-12-19 | W1 | Website claims add optional `snippetLang`, PDF texts add optional `lang` | Screen readers need the language of original text |
