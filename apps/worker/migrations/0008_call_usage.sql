ALTER TABLE users ADD COLUMN mailbox TEXT GENERATED ALWAYS AS (
  CASE WHEN email IS NULL THEN 'id:' || id
  WHEN lower(substr(email,instr(email,'@'))) IN ('@gmail.com','@googlemail.com')
    THEN replace(lower(substr(email,1,min(instr(email || '+','+'),instr(email,'@'))-1)),'.','') || '@gmail.com'
  ELSE lower(substr(email,1,min(instr(email || '+','+'),instr(email,'@'))-1) || substr(email,instr(email,'@'))) END
) VIRTUAL;
CREATE INDEX users_mailbox ON users(mailbox);
