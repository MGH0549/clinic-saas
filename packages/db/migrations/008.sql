ALTER TABLE memberships ADD COLUMN recovery_hash text, ADD COLUMN recovery_until timestamptz, ADD COLUMN pending_secret text;
ALTER TABLE patients ADD COLUMN allergies text, ADD COLUMN chronic_conditions text;
