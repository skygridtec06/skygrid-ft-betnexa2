-- Usernames are display names entered by users, not unique account identifiers.
-- Phone numbers and email addresses remain protected by their own unique constraints.
ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_username_key;
