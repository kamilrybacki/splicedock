# Self-hosting

This guide takes a single Splicedock gateway from `docker run` to something you can leave running:
HTTPS in front of the admin UI, a minimal Kubernetes deployment, backups, and a container-based
SQLite to Postgres migration. Reference material lives in [operations](operations.md) and
[observability](observability.md).

## What you run

| Port | Serves | Who connects |
|---|---|---|
| 8788 | MCP endpoint | Agents and MCP clients |
| 8789 | Admin UI, admin API, `/metrics`, `/api/v1/health` | You, Prometheus, probes |

State lives in one database. SQLite (the default, `/var/splicedock/data/splicedock.db`) means a
**single replica**. Postgres (`SPLICEDOCK_DB_DSN`) allows several. Profiles, tokens, approvals,
grants, API keys saved in the admin UI and enrolled WebAuthn keys are in that database, so back it
up. Skills that you upload, import or let agents learn are files in `skills.dirs`, and result files
are in `result_files.dir`; back up these directories too if you use them.

Secrets stay out of the configuration file. Pass `SPLICEDOCK_ADMIN_TOKEN` (and, when you use them,
`SPLICEDOCK_METRICS_TOKEN` and `SPLICEDOCK_DB_DSN`) as environment variables or a Kubernetes Secret.

[Environment variables](https://docs.splicedock.dev/self-hosting.html#environment) lists all of them with
their defaults, and [Admin API](https://docs.splicedock.dev/admin-api.html) every route of the admin port.

## HTTPS and a reverse proxy

Serve the admin port over HTTPS before you open it to anything other than `localhost`.

- The admin session cookie is always `Secure`. A browser does not keep it over plain HTTP, so signing
  in to a remote admin UI over `http://` does not work. Chrome, Edge and Firefox make an exception for
  `localhost` and `127.0.0.1`. Safari may not: use another browser there, or HTTPS.
- WebAuthn (strong approval, key enrollment) only works on an HTTPS origin, and
  `server.consent.origin` must be exactly that origin.

Publish only the proxy. Bind the container ports to loopback (`-p 127.0.0.1:8789:8789`) or keep them
inside the cluster, and let the proxy terminate TLS.

`POST /mcp` accepts JSON-RPC bodies up to `server.max_request_bytes` (default 8 MiB, allowed 64 KiB to 64 MiB).
A larger body gets a 413 and a `mcp request failed` warning with `declared_bytes` and `limit_bytes`. A proxy can
refuse the request before that: nginx does so above 1 MiB by default, so set `client_max_body_size` to at least the
gateway's limit. If you set a limit in Caddy (`request_body max_size`), do the same there.

### Caddy

Caddy obtains and renews certificates by itself.

```
splicedock.example.com {
    reverse_proxy 127.0.0.1:8789
}

mcp.example.com {
    reverse_proxy 127.0.0.1:8788 {
        flush_interval -1
    }
}
```

### nginx

```
server {
    listen 443 ssl;
    server_name splicedock.example.com;
    ssl_certificate     /etc/ssl/splicedock/fullchain.pem;
    ssl_certificate_key /etc/ssl/splicedock/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8789;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
}

server {
    listen 443 ssl;
    server_name mcp.example.com;
    ssl_certificate     /etc/ssl/splicedock/fullchain.pem;
    ssl_certificate_key /etc/ssl/splicedock/privkey.pem;
    client_max_body_size 8m;          # the gateway's default limit

    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_http_version 1.1;
        proxy_buffering off;          # keep streamed MCP responses flowing
        proxy_read_timeout 3600s;
    }
}
```

### Check it

```bash
curl -fsS https://splicedock.example.com/api/v1/health
# {"data":{"status":"ok"}}
```

`/api/v1/health` needs no token and suits load balancer and Kubernetes probes. `/metrics` is open
unless you set `SPLICEDOCK_METRICS_TOKEN`; set it, or do not route `/metrics` through the public proxy.

Set `server.consent.rp_id` and `origin` to the admin hostname. Without them the gateway does not start,
unless you set `server.consent.enabled: false`. Strong approval also needs
`server.consent.hardware_roots` (see [access policy](access-policy.md#strong-approval)).

## Kubernetes

A minimal single-replica deployment with SQLite on a volume. Replace the image tag, hostnames and
storage class for your cluster, and replace the placeholder configuration with your own (start from the
[annotated example](../splicedock.example.yaml)). Do not commit the Secret with a real token: create
it with `kubectl create secret generic splicedock --from-literal=SPLICEDOCK_ADMIN_TOKEN=...` or your
secret manager instead.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: splicedock
type: Opaque
stringData:
  SPLICEDOCK_ADMIN_TOKEN: "replace-with-openssl-rand-hex-32"
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: splicedock-config
data:
  splicedock.yaml: |
    server:
      port: 8788
      admin_port: 8789
      admin_token_env: SPLICEDOCK_ADMIN_TOKEN
      require_profile_token: true
      consent:
        rp_id: splicedock.example.com
        origin: https://splicedock.example.com
    profiles:
      default:
        tools: ["__no_tools__"]
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: splicedock-data
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: splicedock
spec:
  replicas: 1
  strategy:
    type: Recreate          # SQLite: never two pods on the same volume
  selector:
    matchLabels:
      app.kubernetes.io/name: splicedock
  template:
    metadata:
      labels:
        app.kubernetes.io/name: splicedock
    spec:
      securityContext:
        runAsUser: 1000
        runAsGroup: 1000
        fsGroup: 1000
      containers:
        - name: splicedock
          image: ghcr.io/kamilrybacki/splicedock:v8.1.0
          ports:
            - { name: mcp, containerPort: 8788 }
            - { name: admin, containerPort: 8789 }
          envFrom:
            - secretRef: { name: splicedock }
          volumeMounts:
            - { name: config, mountPath: /etc/splicedock, readOnly: true }
            - { name: data, mountPath: /var/splicedock/data }
          readinessProbe:
            httpGet: { path: /api/v1/health, port: admin }
          livenessProbe:
            httpGet: { path: /api/v1/health, port: admin }
            initialDelaySeconds: 10
      volumes:
        - name: config
          configMap: { name: splicedock-config }
        - name: data
          persistentVolumeClaim: { claimName: splicedock-data }
---
apiVersion: v1
kind: Service
metadata:
  name: splicedock
  labels:
    app.kubernetes.io/name: splicedock
spec:
  selector:
    app.kubernetes.io/name: splicedock
  ports:
    - { name: mcp, port: 8788, targetPort: mcp }
    - { name: admin, port: 8789, targetPort: admin }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: splicedock
spec:
  tls:
    - hosts: [splicedock.example.com, mcp.example.com]
      secretName: splicedock-tls
  rules:
    - host: splicedock.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: { service: { name: splicedock, port: { name: admin } } }
    - host: mcp.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend: { service: { name: splicedock, port: { name: mcp } } }
```

Notes:

- `fsGroup: 1000` with `runAsUser: 1000` makes the volume writable. When the pod does not start as
  root, the image does not change ownership itself.
- With SQLite keep `replicas: 1` and `strategy: Recreate`. For several replicas, set
  `SPLICEDOCK_DB_DSN` (put it in the Secret) and drop the data volume. Replicas then share one
  Postgres and pick up each other's changes (see
  [operations](operations.md#multi-replica-cache-invalidation-postgres)).
- Mount anything the tools need (SSH keys, a kubeconfig) readable by UID 1000.
- Add the TLS annotations for your ingress controller or cert-manager.

## Back up and restore

### What to keep

| Item | Where it lives |
|---|---|
| Database | `/var/splicedock/data/splicedock.db` (SQLite) or your Postgres database |
| Configuration | `splicedock.yaml` (keep it in version control) |
| Skill and result files | The directories in `skills.dirs` and `result_files.dir`, if you use them |
| Secrets | `SPLICEDOCK_ADMIN_TOKEN` and the other variables you pass in (keep them in your secret manager). Keep the same admin token: API keys saved in the admin UI are encrypted with it, and with another token you must enter them again |

Profile tokens are stored as hashes. After a restore the existing tokens keep working, and the
admin token comes from the environment.

### SQLite

Stop the gateway first so the database is not changing, then copy the volume. The `.db` file and
any `-wal` / `-shm` companions must stay together.

```bash
docker stop splicedock
docker run --rm -v splicedock-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/splicedock-data-$(date +%F).tgz -C /data .
docker start splicedock
```

Restore into an empty volume and start the gateway again:

```bash
docker stop splicedock
docker run --rm -v splicedock-data:/data -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/splicedock-data-2026-11-30.tgz -C /data && chown -R 1000:1000 /data'
docker start splicedock
```

In Kubernetes, scale the Deployment to 0, copy the volume contents with a short-lived pod that
mounts the claim, then scale back to 1.

### Make an SQLite file smaller

An SQLite file keeps its size when the gateway deletes old data, and new data fills the free space.
To give that space back, compact the file while the gateway is stopped. Make a backup first. The
command needs free disk space for a second copy of the data.

```bash
docker stop splicedock
docker run --rm -v splicedock-data:/var/splicedock/data --user 1000:1000 --entrypoint node \
  ghcr.io/kamilrybacki/splicedock:v8.1.0 \
  -e "new (require('better-sqlite3'))('/var/splicedock/data/splicedock.db').exec('VACUUM')"
docker start splicedock
```

### Postgres

```bash
pg_dump --format=custom --file splicedock-$(date +%F).dump "$SPLICEDOCK_DB_DSN"
pg_restore --clean --if-exists --dbname "$SPLICEDOCK_DB_DSN" splicedock-2026-11-30.dump
```

Stop the gateway replicas before a restore.

### Check a restore

```bash
curl -fsS https://splicedock.example.com/api/v1/health
```

Then sign in to the admin UI and confirm that your profiles, tools and approval history are there,
and that one existing profile token still connects. Run a restore into a scratch environment now
and then, so you know the backup works before you need it.

## Move SQLite to Postgres from the container

The image entrypoint always starts the gateway and does not pass arguments on, so run the one-shot
command with `--entrypoint`. Stop the gateway first and back up the database
(see above).

```bash
export SPLICEDOCK_DB_DSN='postgres://USER:PASSWORD@HOST:5432/DBNAME'
docker run --rm \
  -e SPLICEDOCK_DB_DSN \
  -v splicedock-data:/var/splicedock/data \
  --user 1000:1000 \
  --entrypoint node \
  ghcr.io/kamilrybacki/splicedock:v8.1.0 \
  /app/dist/main.js db migrate-sqlite-to-pg --sqlite /var/splicedock/data/splicedock.db
```

Exporting the DSN and passing `-e SPLICEDOCK_DB_DSN` keeps the password out of the command line and
the shell history of the `docker run` line. The command copies the data in one transaction and verifies
row counts. It refuses a target that already holds data. `--force` deletes that data and copies the
SQLite data in its place. Exit code `0` means success. Start the gateway with `SPLICEDOCK_DB_DSN` set; profile tokens keep working. Details are in
[operations](operations.md#migrating-sqlite-data-to-postgres).
