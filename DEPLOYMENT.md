# Deploy BloomMonitor on a Linux PC

Run BloomMonitor at home or in the office, open it from anywhere, and update it by pushing to GitHub.

```
 Your phone / laptop                     GitHub (private repo)
        │ https://monitor.example.com          │ push to main
        ▼                                      ▼
 Cloudflare edge: HTTPS + Access login    check job: lint + build
        │                                      │
        │ tunnel (opened from the PC)          │ job picked up by the PC's runner
 ┌──────┼──────────── Linux PC ────────────────┼───────────────┐
 │      ▼                                      ▼               │
 │ cloudflared → nginx 127.0.0.1:8080     GitHub runner        │
 │                  │                          │ deploy.sh     │
 │                  ▼                          ▼               │
 │          BloomMonitor container 127.0.0.1:3000              │
 │                  │ SQLite in a Docker volume                │
 └──────────────────┼──────────────────────────────────────────┘
                    ▼ sts:AssumeRole → your AWS accounts
```

The tunnel and the runner both connect **outward**. You need no public IP, port forwarding or open router ports.

Replace these everywhere:

| Placeholder | Your value |
|---|---|
| `YOUR_USER/BloomMonitor` | your GitHub repository |
| `monitor.example.com` | the address you want to use |

**You need**
- Ubuntu 22.04/24.04 or Debian 12 on a PC that stays on. 4 GB RAM and 10 GB free disk are comfortable.
- A domain whose DNS is managed by Cloudflare, and a Cloudflare Zero Trust organization.
- A **private** GitHub repository.
- AWS access to create an IAM user in the hub account.

## The whole path

| Part | What you do | Where | Finished when |
|---|---|---|---|
| 1 | Put the code on GitHub | Windows | The repo is on GitHub and says **Private** |
| 2 | Install Docker, nginx, firewall | Linux, sudo user | `docker compose version` prints 2.24.4+ |
| 3 | **Clone the project** | Linux, `bloom` | `/opt/bloommonitor/README.md` exists |
| 4 | Configure, build, move data, start | Linux, `bloom` | The app answers `401` on port 3000 |
| 5 | nginx | Linux, sudo user | nginx answers `401` on port 8080 |
| 6 | Cloudflare login | Browser | An Access application exists for your hostname |
| 7 | Cloudflare Tunnel | Linux + browser | The site opens from mobile data after login |
| 8 | Automatic updates | Windows + Linux | The Deploy workflow is green |
| 9 | Connect AWS accounts | Browser | **Test connection** passes |
| 10 | Final tests | Everywhere | Every box is ticked |

**Two Linux users.** Look at your prompt before each command:
- `you@pc` is your normal user with `sudo`. Use it unless a step says otherwise.
- `bloom@pc` owns the app and has no `sudo`. Enter with `sudo -iu bloom`, leave with `exit`.

---

## Part 1: Put the code on GitHub (Windows PC)

The project must be on GitHub before Linux can clone it. If it already is, check it is private and go to Part 2.

`.gitignore` already excludes `.env*`, `config.yaml` and `data/` (your database and External ID).

On https://github.com/new create a repository named `BloomMonitor`. Choose **Private** (check this, because GitHub may
preselect Public) and add no README, .gitignore or license. Then in `D:\OFFICE\BloomMonitor`:

```powershell
git init -b main
git add .
git status
```

Check that `data/`, `.env` and `config.yaml` are **not** listed. Then:

```powershell
# Only if git has never been used on this PC:
# git config --global user.name "Your Name"
# git config --global user.email "you@example.com"
git commit -m "Initial commit"
git remote add origin https://github.com/YOUR_USER/BloomMonitor.git
git push -u origin main
```

Keep it private: Part 8 lets workflows in this repository run commands on your PC.

## Part 2: Prepare the Linux PC

Packages:

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates nginx ufw
curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
sudo sh /tmp/get-docker.sh
sudo systemctl enable --now docker nginx
docker compose version    # must be 2.24.4 or newer
```

Stop the PC from sleeping:

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

Firewall. If you use SSH, allow it **before** enabling the firewall or you will lock yourself out:

```bash
sudo ufw allow OpenSSH      # skip if you don't use SSH
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw enable
```

Create a user that owns the app and, later, runs the deployments:

```bash
sudo useradd -m -s /bin/bash bloom
sudo usermod -aG docker bloom
sudo install -d -o bloom -g bloom /opt/bloommonitor
```

> Membership of the `docker` group is equivalent to root on this PC. Anyone who can push to `main` can
> therefore control the PC once Part 8 is set up.

## Part 3: Clone the project

Create a read-only deploy key:

```bash
sudo -iu bloom
mkdir -p -m 700 ~/.ssh
ssh-keygen -t ed25519 -N "" -f ~/.ssh/bloommonitor_deploy
cat > ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/bloommonitor_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
cat ~/.ssh/bloommonitor_deploy.pub
```

On GitHub: repository → **Settings → Deploy keys → Add deploy key**. Paste the line and leave **Allow write access** off.

Still as `bloom`:

```bash
git clone git@github.com:YOUR_USER/BloomMonitor.git /opt/bloommonitor
cd /opt/bloommonitor
```

When SSH asks about GitHub's fingerprint, compare it with the list in GitHub's documentation
("GitHub's SSH key fingerprints") before answering `yes`.

**Check:** `ls` shows `README.md`, `Dockerfile`, `docker-compose.yml` and `src`. Stay logged in as `bloom` for Part 4.

## Part 4: Configure and start the app

### 4.1 AWS keys for the hub

A home PC has no EC2 instance role, so it needs an IAM user:

1. In the **hub** AWS account, create an IAM user without console access.
2. Attach an inline policy with the contents of `iam/hub-policy.json`.
3. Create one access key.

The policy can only assume the BloomMonitor roles and read prices. If you only want monitoring, remove the
`BloomMonitorOperator` ARN from it, so this PC can never change AWS resources.

### 4.2 Secrets

As `bloom` in `/opt/bloommonitor`:

```bash
install -m 600 /dev/null .env     # only bloom can read it
cat > .env <<EOF
BLOOM_USER=admin
BLOOM_PASSWORD=$(openssl rand -hex 24)
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
EOF
nano .env     # fill in the two AWS values. Ctrl+O, Enter saves; Ctrl+X exits
```

Save the generated password in your password manager. If you change it, avoid `$`, which Docker Compose treats as a variable.

### 4.3 Server-only Compose settings

`docker-compose.yml` publishes port 3000 on `127.0.0.1` only, because Docker's published ports bypass ufw.
This override repeats that binding, so the port stays private even if the default is ever changed:

```bash
cat > docker-compose.override.yml <<'EOF'
services:
  bloommonitor:
    image: bloommonitor:latest
    ports: !override
      - "127.0.0.1:3000:3000"
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    # Optional: uncomment to use a config.yaml (create the file first)
    # volumes:
    #   - ./config.yaml:/app/config/config.yaml:ro
EOF
```

Keep this file on the PC only. Compose loads it automatically, and updates don't touch it.

### 4.4 Build

```bash
docker compose build
```

The first build can take several minutes. **Check:** `docker image ls bloommonitor` lists `latest`.

### 4.5 Move your existing data (do this if you already added accounts)

A new database generates a **new External ID**, and the AWS roles you already deployed would reject it.
Moving the database keeps the External ID, accounts and history.

On Windows, stop BloomMonitor, then:

```powershell
cd D:\OFFICE\BloomMonitor
node -e "new (require('node:sqlite').DatabaseSync)('data/bloommonitor.db').prepare('VACUUM INTO ?').run('data/migrate.db')"
```

This also includes recent changes still held in the `-wal` file. Copy it to the Linux PC
(find its IP there with `hostname -I`; without SSH, use a USB stick to put it at `/tmp/migrate.db`):

```powershell
scp data\migrate.db YOUR_LINUX_USER@LINUX_PC_IP:/tmp/migrate.db
```

On Linux, in a second terminal as your sudo user:

```bash
sudo install -o bloom -g bloom -m 600 /tmp/migrate.db /opt/bloommonitor/migrate.db
sudo rm /tmp/migrate.db
```

Back in the `bloom` terminal:

```bash
cd /opt/bloommonitor
docker compose run --rm --user root -v "$PWD/migrate.db:/in.db:ro" bloommonitor \
  sh -c 'rm -f /app/data/bloommonitor.db* && cp /in.db /app/data/bloommonitor.db && chown -R node:node /app/data'
rm migrate.db
```

This replaces any database already in the volume.

Don't run the Windows copy again with the scheduler on. Two copies mean double AWS API charges, duplicate alerts and,
with automation policies, two processes changing the same resources. For development use `BLOOM_DISABLE_SCHEDULER=1`.

### 4.6 Start and check

```bash
docker compose up -d
docker compose ps
docker compose port bloommonitor 3000                           # must print 127.0.0.1:3000
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/api/run  # 401 = running, login required
curl -s -u admin http://127.0.0.1:3000/api/run                   # enter the password; prints scheduler status
exit                                                            # back to your sudo user
```

Docker starts the container again after a reboot (`restart: unless-stopped`).

## Part 5: nginx

```bash
sudo tee /etc/nginx/sites-available/bloommonitor >/dev/null <<'EOF'
# Drop requests for any other hostname
server {
    listen 127.0.0.1:8080 default_server;
    server_name _;
    return 444;
}

server {
    listen 127.0.0.1:8080;
    server_name monitor.example.com;

    client_max_body_size 2m;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header X-Content-Type-Options nosniff always;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";

        # Next.js rejects button/form actions if these don't match the browser's address
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-Host  $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For   $http_cf_connecting_ip;

        # Pages are streamed
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
EOF
APP_HOST=monitor.example.com      # <-- put your hostname here
sudo sed -i "s/monitor\.example\.com/$APP_HOST/" /etc/nginx/sites-available/bloommonitor
sudo ln -sf /etc/nginx/sites-available/bloommonitor /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default     # only if nothing else on this PC uses it
sudo nginx -t && sudo systemctl reload nginx

curl -s -o /dev/null -w '%{http_code}\n' -H "Host: $APP_HOST" http://127.0.0.1:8080/api/run   # 401
```

nginx needs no certificate: Cloudflare provides HTTPS, and the tunnel encrypts traffic to the PC.

## Part 6: Cloudflare Zero Trust login (before publishing)

Create the login rule **first**. A tunnel route without Access is open to the internet.

1. **Zero Trust → Integrations → Identity providers**: make sure a login method exists. Newer organizations use
   *Cloudflare* by default. Add *One-time PIN* to log in with a code sent by email, or add Google or GitHub.
2. **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private**.
3. **Add public hostname**: `monitor.example.com`, with no path so the whole site is covered.
4. Under **Access policies**, create a policy with action **Allow** and *Include → Emails →* your address
   (and anyone else who needs access). Don't *Include* "Everyone" or a login method: *Include* rules are combined
   with OR, so that would let in anyone who can log in.
5. Choose the login methods and a session duration such as 24 hours, then **Create**.

Enable 2-factor authentication on your Cloudflare and GitHub accounts.

## Part 7: Cloudflare Tunnel

Install `cloudflared`:

```bash
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared
```

1. Cloudflare dashboard: **Networking → Tunnels → Create a tunnel**. Name it `bloommonitor`, then **Create Tunnel**.
2. Choose your Linux version and run the service command it shows:
   ```bash
   sudo cloudflared service install <TUNNEL_TOKEN>
   ```
   The token is a secret. Don't commit it.
3. When it is connected, choose **Continue**.
4. **Routes → Add route → Published application**:
   - Subdomain and domain: `monitor` + `example.com`
   - Service URL: `http://localhost:8080`
   - **Add route**

   This publishes the proxied hostname. Don't create an A record to your home IP.

Check:

```bash
systemctl status cloudflared --no-pager
curl -sI https://monitor.example.com | head -5    # must redirect to a cloudflareaccess.com login
```

If that shows the BloomMonitor login page instead of a cloudflareaccess.com redirect, Access isn't protecting the site. Remove the route and recheck Part 6.

Then open the address on a phone using mobile data. You log in to Cloudflare, then with the BloomMonitor user and
password. Keep both: the second still protects the app if the Access rule is changed by mistake.

---

## Part 8: Automatic updates from GitHub

Push to `main` → GitHub checks lint and build → your PC downloads that commit, builds it, restarts and checks it.
If the new version doesn't start, the previous image is restored.

### 8.1 Add three files to the repository (Windows PC)

`.gitattributes` (keeps Linux line endings):

```
*.sh text eol=lf
```

`deploy/deploy.sh`:

```bash
#!/usr/bin/env bash
# Deploys one commit of main and returns to the previous image if it doesn't start.
set -euo pipefail

APP=/opt/bloommonitor
IMAGE=bloommonitor

healthy() {
  for _ in $(seq 1 30); do
    if docker compose exec -T bloommonitor node -e "
      const auth = 'Basic ' + btoa(process.env.BLOOM_USER + ':' + process.env.BLOOM_PASSWORD);
      fetch('http://127.0.0.1:3000/api/run', { headers: { authorization: auth } })
        .then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1));
    " >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

# Fails if port 3000 is published anywhere except 127.0.0.1 (Docker bypasses ufw)
local_only() {
  local ports
  ports="$(docker port "$(docker compose ps -q bloommonitor)" 3000/tcp 2>/dev/null)" || ports=""
  if [ -n "$ports" ] && ! grep -qv '^127\.0\.0\.1:' <<<"$ports"; then return 0; fi
  echo "Port 3000 is not limited to 127.0.0.1: ${ports:-not published}"
  return 1
}

# Everything is in a function so bash reads the whole file before git replaces it.
main() {
  local target="${1:-origin/main}" old has_previous=0
  cd "$APP"
  git fetch --prune origin main
  git merge-base --is-ancestor "$target" origin/main || { echo "$target is not on main"; exit 1; }

  old="$(git rev-parse HEAD)"
  if docker image tag "$IMAGE:latest" "$IMAGE:previous" 2>/dev/null; then has_previous=1; fi

  git reset --hard "$target"
  if ! docker compose build; then
    git reset --hard "$old"
    echo "Build failed. The running version was not changed."
    exit 1
  fi

  if docker compose up -d && healthy && local_only; then
    docker image prune -f >/dev/null
    docker builder prune -f --filter until=168h >/dev/null
    echo "Deployed $(git rev-parse --short HEAD)"
    exit 0
  fi

  echo "New version is not healthy. On the server: docker compose logs"
  if [ "$has_previous" = 1 ]; then
    git reset --hard "$old"
    docker image tag "$IMAGE:previous" "$IMAGE:latest"
    docker compose up -d --no-build --force-recreate
    if healthy; then echo "Rolled back to ${old:0:7}"; else echo "ROLLBACK ALSO FAILED"; fi
  fi
  exit 1
}

main "$@"
```

`.github/workflows/deploy.yml`:

```yaml
name: Deploy

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npm run build
      # Only runtime dependencies ship in the image, so dev tools don't block a deploy
      - run: npm audit --omit=dev --audit-level=high
      - run: docker build -t bloommonitor:ci .
      - uses: aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0.36.0
        with:
          image-ref: bloommonitor:ci
          severity: CRITICAL,HIGH
          ignore-unfixed: true
          exit-code: "1"

  deploy:
    needs: check
    if: github.ref == 'refs/heads/main'
    runs-on: [self-hosted, linux, bloommonitor]
    timeout-minutes: 30
    concurrency:
      group: deploy
      cancel-in-progress: false
    steps:
      # Run deploy.sh from the pushed commit, so the server never needs a manual pull first.
      - run: |
          git -C /opt/bloommonitor fetch --prune origin main
          git -C /opt/bloommonitor show "$GITHUB_SHA:deploy/deploy.sh" | bash -s -- "$GITHUB_SHA"
```

Don't push yet.

### 8.2 Install the runner on the Linux PC

On GitHub: repository → **Settings → Actions → Runners → New self-hosted runner → Linux**. As `bloom`, run the
**Download** commands shown there, inside this folder:

```bash
sudo -iu bloom
mkdir -p ~/actions-runner && cd ~/actions-runner
# ...paste GitHub's download, checksum and extract commands here...
./config.sh --url https://github.com/YOUR_USER/BloomMonitor --token <TOKEN_FROM_THAT_PAGE> \
  --labels bloommonitor --unattended
exit
```

Install it as a service, as your sudo user:

```bash
sudo bash -c 'cd /home/bloom/actions-runner && ./bin/installdependencies.sh && ./svc.sh install bloom && ./svc.sh start && ./svc.sh status'
```

The Runners page should show it as **Idle**.

### 8.3 First deployment

The script has to exist on the PC once before the workflow can call it. Commit and push from Windows:

If the push is refused because of the `workflow` scope, run `gh auth refresh -s workflow` (or sign in to git again) and retry.

```powershell
git add .gitattributes deploy .github
git commit -m "Add automatic deployment"
git push
```

Within a minute or so, before the check job finishes, run this on the Linux PC:

```bash
sudo -iu bloom git -C /opt/bloommonitor pull --ff-only
```

If you were too late, the deploy job fails with "No such file". Run the command, then choose **Re-run failed jobs**.

From now on, every push to `main` updates the server. If the PC is off, the job waits in GitHub's queue for up to 24 hours.
After that, start it with **Actions → Deploy → Run workflow**.

### 8.4 Go back to an older version

Either `git revert <commit>` and push (recommended), or re-run an older successful run of the Deploy workflow.

Rolling back restores the **code only**, not the database. The restart takes a few seconds, during which the site is
unavailable. `.env`, `config.yaml`, `docker-compose.override.yml` and the data volume are never replaced.

---

## Part 9: Connect your AWS accounts

**If you moved your database in 4.5** and the new IAM user is in the **same hub account** as before, your roles still work.
Open **Accounts**, run the connection test on each account, and go to Part 10.

**Otherwise**, open **Accounts** in the dashboard. It shows your `HubAccountId` and `ExternalId`. Then, for each AWS account:

1. Sign in to that AWS account → **CloudFormation → Create stack** and upload a template file.
2. Upload `iam/member-role.cloudformation.yaml` (the Accounts page can download it).
3. Enter the `HubAccountId` and `ExternalId`, accept the IAM acknowledgement, and create the stack.
4. Back on **Accounts**: enter the 12-digit ID and a name, press **Test connection**, then **Add account**.

For many accounts in one AWS Organization, use a StackSet and auto-discovery. See *Setup* in [README.md](README.md).

Only if you want BloomMonitor to **change** resources, also deploy `iam/member-operator-role.cloudformation.yaml` in that
account. Without it, the app only monitors.

Cost data can be about a day old.

## Part 10: Final tests

Reboot the PC with `sudo reboot`, wait two minutes, then check:

```bash
systemctl is-active docker nginx cloudflared          # active, three times
systemctl list-units 'actions.runner.*' --no-pager    # running
sudo -iu bloom bash -c 'cd /opt/bloommonitor && docker compose ps && docker compose port bloommonitor 3000'
```

- [ ] All services came back by themselves after the reboot
- [ ] `docker compose port` prints `127.0.0.1:3000`
- [ ] From another device on your network, `http://LINUX_PC_IP:3000` and `:8080` do **not** open
- [ ] On mobile data, the site asks for the Cloudflare login and then the app password
- [ ] An email address that is **not** in the Access policy cannot get in
- [ ] The connection test passes for every AWS account
- [ ] A button in the dashboard works through the public address
- [ ] A small change pushed to `main` gives a green **Deploy** run, and `sudo -iu bloom git -C /opt/bloommonitor log -1` shows it
- [ ] The Windows copy is stopped
- [ ] A backup was created and copied to another machine (below)

That is the end of the installation.

---

## Maintenance

**Back up every night.** As `bloom`:

```bash
cat > ~/backup.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd /opt/bloommonitor
mkdir -p ~/backups
docker compose exec -T bloommonitor sh -c 'rm -f /app/data/backup.db && node -e "new (require(\"node:sqlite\").DatabaseSync)(\"/app/data/bloommonitor.db\").prepare(\"VACUUM INTO ?\").run(\"/app/data/backup.db\")"'
docker compose cp bloommonitor:/app/data/backup.db ~/backups/bloommonitor-$(date +%F).db
find ~/backups -name 'bloommonitor-*.db' -mtime +14 -delete
EOF
chmod 700 ~/backup.sh
~/backup.sh && ls -lh ~/backups
(crontab -l 2>/dev/null || true; echo '30 2 * * * $HOME/backup.sh') | crontab -
```

To restore: `docker compose down` (without `-v`), copy the backup to `/opt/bloommonitor/migrate.db`, run the
`docker compose run` command from 4.5, then `docker compose up -d`.

Copy backups to another machine too. Never run `docker compose down -v`: `-v` deletes the database.

**Logs**

| What | Command |
|---|---|
| App (as `bloom`, in `/opt/bloommonitor`) | `docker compose logs -f` |
| nginx | `sudo tail -f /var/log/nginx/error.log` |
| Tunnel | `journalctl -u cloudflared -f` |
| Runner | `journalctl -u 'actions.runner.*' -f` |

**Update the PC**: `sudo apt-get update && sudo apt-get upgrade` (includes cloudflared, nginx and Docker).

**Change `.env`**: edit it, then run `docker compose up -d`.

## Troubleshooting

| Problem | Likely cause |
|---|---|
| Cloudflare error 1033 | `cloudflared` isn't connected: `systemctl status cloudflared` |
| Cloudflare 502, or nginx 444/empty reply | Wrong service URL (`http://localhost:8080`), or `server_name` differs from your hostname |
| nginx 502 | The container is stopped: `docker compose ps` |
| Pages load but buttons and forms fail | `Host` / `X-Forwarded-Host` lines missing from nginx |
| Cloudflare 524 after "run now" | The job took longer than Cloudflare waits. Reload the page later |
| Tunnel never connects | Network blocks outbound port 7844 |
| Login password rejected | `$` in the password, or `.env` changed without `docker compose up -d` |
| `AccessDenied` on AssumeRole | External ID differs (see 4.5), or the hub IAM user lacks `iam/hub-policy.json` |
| Signature / clock errors from AWS | Wrong PC time: `timedatectl set-ntp true` |
| Deploy job stays queued | Runner offline, or missing the `bloommonitor` label |
