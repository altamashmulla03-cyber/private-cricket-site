---
name: security-check
description: Check access control and secrets before a release
---

1. Confirm every table has row level security enabled.
2. Test as signed out, non-member, viewer, scorer and admin.
3. Search the repository for service role keys and stream keys.
4. Report problems first. Do not fix until approved.
