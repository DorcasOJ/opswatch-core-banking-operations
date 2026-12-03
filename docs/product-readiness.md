Product readiness checklist
This is where we assess whether Core Ops is actually ready to be demonstrated as a product.
Functional readiness

- [ ] Login and authentication work
- [ ] Roles and permissions enforced
- [ ] Transaction monitoring works
- [ ] Search and filtering work
- [ ] Investigation view works
- [ ] Requery scenarios work
- [ ] Reversal decision logic works
- [ ] Verification reports work
- [ ] Four-eyes approval enforced
- [ ] Reconciliation works
- [ ] All six exception types work
- [ ] Exception approval works
- [ ] API Health works
- [ ] Alerts work
- [ ] Acknowledgement and ownership work
- [ ] Escalations work
- [ ] Notifications work
- [ ] Audit logs work
- [ ] Simulator works
- [ ] All payment channels function
      Security readiness
- [ ] Unauthorized API requests rejected
- [ ] Invalid tokens rejected
- [ ] Expired tokens rejected
- [ ] Role restrictions enforced server-side
- [ ] Self-approval blocked
- [ ] Sensitive information masked
- [ ] Service key protected
- [ ] Secrets not committed to GitHub
- [ ] Audit records cannot be edited or deleted
      Reliability readiness
- [ ] PostgreSQL persists data after application restart
- [ ] Application recovers after restart
- [ ] n8n outage doesn't lose alerts
- [ ] Duplicate notifications prevented
- [ ] Failed automation attempts recover
- [ ] Database constraints protect financial operations
- [ ] Docker deployment works
      Product readiness
- [ ] No broken navigation
- [ ] No major console errors
- [ ] Loading states work
- [ ] Empty states work
- [ ] Error messages are understandable
- [ ] Dashboard metrics reflect actual data
- [ ] Mobile layout tested
- [ ] Dark mode tested
- [ ] Demo data can be reset
- [ ] Demo walkthrough is repeatable
