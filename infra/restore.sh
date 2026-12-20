#!/bin/sh
set -eu
pg_dump -U postgres -Fc -f /tmp/fixture.dump postgres
createdb -U postgres recovery
pg_restore -U postgres -d recovery --exit-on-error /tmp/fixture.dump
test "$(psql -U postgres -d recovery -Atc "select count(*) from patients where full_name='Test Name'")" = 1
test "$(psql -U postgres -d recovery -Atc "select count(*) from pg_class where relname='patients' and relforcerowsecurity")" = 1
echo "Recovered synthetic patient and forced RLS"
