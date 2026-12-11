# Production Monitoring Setup Guide

These scripts target a standalone Question Maker Compose installation with the checked-in container names. The example crontab is an installation option. Confirm the checkout path, database identity, ports, and effective schedule on the target host before use. For shared production and s378, follow the [platform deployment guide](../../../core/developer/how-to/deployment.md) and [shared backup runbook](../../../../infra/cron/README.md).

This guide explains how to set up automated monitoring, backups, and health checks for the Question Maker production environment.

## Overview

The monitoring system consists of:
1. **Automated Database Backups** - Daily backups with 7-day retention
2. **Disk Space Monitoring** - Alerts when disk usage exceeds thresholds
3. **Health Check Monitoring** - Monitors container and application health
4. **Restore Script** - Easy database restoration from backups

## Prerequisites

- Scripts must be executable
- Cron access on the server
- Docker containers running
- Log directory writable (or fallback to project directory)

## Setup Instructions

### 1. Copy Scripts to Server

The source scripts are under `apps/extensions/question-maker/scripts/` in the EduAI monorepo. The examples below copy the four monitoring scripts to `/srv/www/questionmaker.ok.ubc.ca/scripts/`. Backup, disk monitoring, and health checks have `PROJECT_DIR` set to `/srv/www/questionmaker.ok.ubc.ca` in the scripts themselves. If you use a different path, update those assignments and the commands and cron entries below. The deploy script uses the full EduAI checkout at `/srv/www/EduAI` by default. Keep its `PROJECT_DIR` pointed at the monorepo root.

```bash
scp apps/extensions/question-maker/scripts/{backup-database,monitor-disk-space,health-check,restore-database}.sh \
  user@host:/srv/www/questionmaker.ok.ubc.ca/scripts/
```

If the source checkout uses Windows line endings, convert the copied scripts to LF before running them.

### 2. Make Scripts Executable

On the server:

```bash
cd /srv/www/questionmaker.ok.ubc.ca/scripts
chmod +x *.sh
```

### 3. Create Log Directory

```bash
sudo mkdir -p /var/log/question-maker
sudo chown $USER:$USER /var/log/question-maker
```

### 4. Set Up Cron Jobs

Edit crontab:

```bash
crontab -e
```

Add these entries (adjust times as needed):

```cron
# Database backup - Daily at 1 AM
0 1 * * * /srv/www/questionmaker.ok.ubc.ca/scripts/backup-database.sh >> /var/log/question-maker/cron-backup.log 2>&1

# Disk space monitoring - Every 6 hours
0 */6 * * * /srv/www/questionmaker.ok.ubc.ca/scripts/monitor-disk-space.sh >> /var/log/question-maker/cron-disk.log 2>&1

# Health check - Every 15 minutes
*/15 * * * * /srv/www/questionmaker.ok.ubc.ca/scripts/health-check.sh >> /var/log/question-maker/cron-health.log 2>&1
```

### 5. Verify Cron Jobs

```bash
crontab -l
```

## Script Details

Check the installed script configuration against these checked-in sources before scheduling any job. The backup script requires the expected Docker container and database. Verify a dump by restoring to an isolated database before relying on it for recovery.

- [Backup script](../../../../apps/extensions/question-maker/scripts/backup-database.sh)
- [Restore script](../../../../apps/extensions/question-maker/scripts/restore-database.sh)
- [Health check](../../../../apps/extensions/question-maker/scripts/health-check.sh)
- [Disk monitor](../../../../apps/extensions/question-maker/scripts/monitor-disk-space.sh)

### backup-database.sh

**Purpose**: Creates compressed database backups with automatic cleanup

**Features**:
- Creates timestamped backups: `eduquery_backup_YYYYMMDD_HHMMSS.sql.gz`
- Automatic retention (keeps 7 days by default)
- Checks that the compressed backup file is nonempty
- Logs all operations

**Configuration**:
- `BACKUP_DIR`: Where backups are stored (default: `$PROJECT_DIR/backups`)
- `RETENTION_DAYS`: How many days to keep backups (default: 7)

**Manual Execution**:
```bash
cd /srv/www/questionmaker.ok.ubc.ca
./scripts/backup-database.sh
```

**View Backups**:
```bash
ls -lh /srv/www/questionmaker.ok.ubc.ca/backups/
```

### monitor-disk-space.sh

**Purpose**: Reports disk threshold breaches through logs and exit codes

**Features**:
- Checks root filesystem usage
- Monitors Docker disk usage
- Tracks backup directory size
- Provides cleanup recommendations

**Thresholds**:
- **Warning**: 80% disk usage
- **Critical**: 90% disk usage

**Exit Codes**:
- `0`: Healthy
- `1`: Warning threshold exceeded
- `2`: Critical threshold exceeded

**Manual Execution**:
```bash
cd /srv/www/questionmaker.ok.ubc.ca
./scripts/monitor-disk-space.sh
```

### health-check.sh

The script changes to its configured `PROJECT_DIR` before running `docker compose ps`. For a monorepo checkout, set `COMPOSE_FILE` to the absolute path of the Compose file used to start the stack. Supply it in the cron environment as well as when testing manually. For the example checkout, add this before the cron commands.

```cron
COMPOSE_FILE=/srv/www/EduAI/apps/extensions/question-maker/docker-compose.yml
```

**Checks**:
- PostgreSQL container status and readiness
- Backend `/healthz` liveness endpoint. Use `/readyz` to check Compose backend readiness.
- Frontend health endpoint
- Apache service status
- Disk space usage

**Exit Codes**:
- `0`: All checks passed
- `1`: One or more checks failed

**Manual Execution**:
```bash
cd /srv/www/questionmaker.ok.ubc.ca
COMPOSE_FILE=/srv/www/EduAI/apps/extensions/question-maker/docker-compose.yml ./scripts/health-check.sh
```

### restore-database.sh

The restore script targets the configured `eduquery-postgres` container and `eduquery` database. The dump may replace existing database objects. Verify backups on an isolated restore target. Use the script against the live database only as part of an authorized recovery.

**Usage**:
```bash
cd /srv/www/questionmaker.ok.ubc.ca
./scripts/restore-database.sh backups/eduquery_backup_20260126_010000.sql.gz
```

**Safety**:
- Requires confirmation before restoring
- Lists available backups if no file specified
- Validates backup file exists

## Monitoring Logs

### View Logs

```bash
# Database backups
tail -f /var/log/question-maker/backup.log

# Disk monitoring
tail -f /var/log/question-maker/disk-monitor.log

# Health checks
tail -f /var/log/question-maker/health-check.log

# Cron output
tail -f /var/log/question-maker/cron-*.log
```

### Log Locations

- Primary: `/var/log/question-maker/`
- Fallback: `/srv/www/questionmaker.ok.ubc.ca/` (if primary not writable)

## Backup Management

### List Backups

```bash
ls -lh /srv/www/questionmaker.ok.ubc.ca/backups/
```

### Manual Backup

```bash
cd /srv/www/questionmaker.ok.ubc.ca
./scripts/backup-database.sh
```

### Restore from Backup

```bash
cd /srv/www/questionmaker.ok.ubc.ca
./scripts/restore-database.sh backups/eduquery_backup_YYYYMMDD_HHMMSS.sql.gz
```

### Clean Up Old Backups

Backups older than 7 days are automatically deleted. To manually clean:

```bash
# Remove backups older than 7 days
find /srv/www/questionmaker.ok.ubc.ca/backups -name "eduquery_backup_*.sql.gz" -mtime +7 -delete

# Or adjust retention in backup-database.sh
```

## Alerting (Future Enhancement)

Currently, scripts log issues but don't send alerts. To add email alerts:

1. Install mail client: `sudo dnf install mailx` (or `postfix`)
2. Configure email in scripts
3. Add email sending on critical failures

Example email alert (to be added):
```bash
if [ $HEALTH_FAILED -eq 1 ]; then
    echo "Health check failed at $(date)" | mail -s "Question Maker Health Alert" admin@example.com
fi
```

## Troubleshooting

### Scripts Not Running

1. Check cron service: `sudo systemctl status crond`
2. Verify crontab: `crontab -l`
3. Check cron logs: `grep CRON /var/log/syslog`

### Permission Errors

```bash
# Make scripts executable
chmod +x scripts/*.sh

# Fix log directory permissions
sudo mkdir -p /var/log/question-maker
sudo chown $USER:$USER /var/log/question-maker
```

### Backup Failures

1. Check container is running: `docker ps | grep postgres`
2. Check disk space: `df -h`
3. Verify backup directory exists and is writable
4. Review backup log: `tail -f /var/log/question-maker/backup.log`

### Health Check Failures

1. Check container status in the deployed stack using `docker compose -f /srv/www/EduAI/apps/extensions/question-maker/docker-compose.yml ps` with the path for your checkout.
2. Test endpoints manually:
   ```bash
   curl http://localhost:8000/healthz
   curl http://localhost:3005/healthz.html
   ```
3. Review the same stack with `docker compose -f /srv/www/EduAI/apps/extensions/question-maker/docker-compose.yml logs`.

## Best Practices

1. **Test Scripts Manually First**: Run each script manually before setting up cron
2. **Monitor Logs Regularly**: Check logs weekly for issues
3. **Verify Backups**: Periodically test restore process
4. **Adjust Thresholds**: Tune disk space thresholds based on your usage
5. **Review Retention**: Adjust backup retention based on storage capacity

## Integration with Daily Deployments

The monitoring example schedules backup at 1 a.m., health checks every 15 minutes, and disk checks every six hours. The [optional deployment cron entry](deployment/cron.md#cron-alternative) runs at 2 a.m. The checked-in systemd release timer schedules deployment around local midnight with up to an hour of random delay. Confirm the effective schedule and backup ordering on the target host.

The January 26, 2026 source recorded the scripts under `/srv/www/questionmaker.ok.ubc.ca/scripts/`, logs under `/var/log/question-maker/`, and backups under the project’s `backups/` directory. Verify those paths on the target installation.
