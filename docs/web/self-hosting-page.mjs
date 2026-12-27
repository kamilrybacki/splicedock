/** Sections of the "Self-hosting" page. Helpers come from pages.mjs to avoid a circular import. */
const CADDY = `splicedock.example.com {
    reverse_proxy 127.0.0.1:8789
}

mcp.example.com {
    reverse_proxy 127.0.0.1:8788 {
        flush_interval -1
    }
}`;

const NGINX = `server {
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
}`;

const K8S = `apiVersion: v1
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
          image: ghcr.io/kamilrybacki/splicedock:v8.2.1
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
            backend: { service: { name: splicedock, port: { name: mcp } } }`;

const SQLITE_BACKUP = `docker stop splicedock
docker run --rm -v splicedock-data:/data:ro -v "$PWD":/backup alpine \\
  tar czf /backup/splicedock-data-$(date +%F).tgz -C /data .
docker start splicedock`;

const SQLITE_RESTORE = `docker stop splicedock
docker run --rm -v splicedock-data:/data -v "$PWD":/backup alpine \\
  sh -c 'rm -rf /data/* && tar xzf /backup/splicedock-data-2026-11-30.tgz -C /data && chown -R 1000:1000 /data'
docker start splicedock`;

const SQLITE_COMPACT = `docker stop splicedock
docker run --rm -v splicedock-data:/var/splicedock/data --user 1000:1000 --entrypoint node \\
  ghcr.io/kamilrybacki/splicedock:v8.2.1 \\
  -e "new (require('better-sqlite3'))('/var/splicedock/data/splicedock.db').exec('VACUUM')"
docker start splicedock`;

const PG_BACKUP = `pg_dump --format=custom --file splicedock-$(date +%F).dump "$SPLICEDOCK_DB_DSN"
pg_restore --clean --if-exists --dbname "$SPLICEDOCK_DB_DSN" splicedock-2026-11-30.dump`;

const MIGRATE = `export SPLICEDOCK_DB_DSN='postgres://USER:PASSWORD@HOST:5432/DBNAME'
docker run --rm \\
  -e SPLICEDOCK_DB_DSN \\
  -v splicedock-data:/var/splicedock/data \\
  --user 1000:1000 \\
  --entrypoint node \\
  ghcr.io/kamilrybacki/splicedock:v8.2.1 \\
  /app/dist/main.js db migrate-sqlite-to-pg --sqlite /var/splicedock/data/splicedock.db`;

const c = text => `<code>${text.replace(/</g, '&lt;')}</code>`;
const link = (href, text) => `<a href="${href}">${text}</a>`;

/** [variables, default, what it does] by topic. tests/unit/docs-coverage.test.ts compares the names with the code. */
const ENVIRONMENT = [
  ['Start, storage and stop', [
    ['SPLICEDOCK_ADMIN_TOKEN', 'none', `Required. The administrator token. ${c('server.admin_token_env')} can name another variable.`],
    ['SPLICEDOCK_CONFIG', '/etc/splicedock/splicedock.yaml', 'The configuration file.'],
    ['SPLICEDOCK_DB_PATH', '/var/splicedock/data/splicedock.db', 'The SQLite database file.'],
    ['SPLICEDOCK_DB_DSN', 'none', `A ${c('postgres://')} address. The gateway then uses that database and not the SQLite file. It does not start when the variable is set but empty.`],
    ['SPLICEDOCK_REQUIRE_POSTGRES', 'off', `With ${c('1')} the gateway does not start without ${c('SPLICEDOCK_DB_DSN')}. Set it when you run several replicas, so that none of them works with an SQLite file of its own.`],
    ['SPLICEDOCK_DB_POOL_MAX', '10', 'Connections of one replica to Postgres, from 1 to 100.'],
    ['SPLICEDOCK_BIN', '/var/splicedock/bin', `The folder for commands that an ${c('install')} script fetches. CLI tools look there first.`],
    ['SPLICEDOCK_TOOL_HOME', 'the temporary folder of the system', `Where each ${c('cli_passthrough')} call gets an empty home folder of its own, which is deleted afterwards. Tools with ${c('isolate_config: false')} do not use it.`],
    ['SPLICEDOCK_DRAIN_TIMEOUT_MS', '25000', `How long a gateway that stops waits for running calls. Up to three more seconds follow for the admin API. ${c('docker stop')} kills a container after 10 seconds, so set less than that or use ${c('docker stop -t 30')}. Kubernetes waits 30 seconds.`],
  ]],
  ['Approvals and notifications', [
    ['APPROVAL_TTL_SEC', '600', `How many seconds a request can wait, from the held call to its repetition. Wins over ${c('server.consent.approval_ttl_seconds')}.`],
    ['SPLICEDOCK_GRANTS', 'off', `${c('1')} turns on ${link('grants.html', 'learned grants')}.`],
    ['SPLICEDOCK_GRANT_NAMESPACES, SPLICEDOCK_GRANT_THRESHOLD, SPLICEDOCK_GRANT_EXCEPTIONS', 'see the page', `What can be ${link('grants.html#enable', 'learned')}. ${c('SPLICEDOCK_GRANT_CONTEXT_MIN_SIM')} from older versions is ignored.`],
    ['SPLICEDOCK_VAPID_PUBLIC_KEY, SPLICEDOCK_VAPID_PRIVATE_KEY, SPLICEDOCK_VAPID_SUBJECT', 'none', `${link('webui.html#phone', 'Notifications on a phone')}. All three are needed.`],
  ]],
  ['Admin port, logs and traces', [
    ['SPLICEDOCK_METRICS_TOKEN', 'none', `The bearer token for ${c('/metrics')}. Without it everybody who reaches the admin port can read the metrics. ${c('server.metrics_token_env')} can name another variable.`],
    ['SPLICEDOCK_AUTHELIA_SECRET', 'none', `For a proxy that signs people in itself, such as Authelia. A request to the admin pages with this value in the header ${c('x-splicedock-authelia')} counts as signed in as ${c('admin')}.`],
    ['SPLICEDOCK_DEMO_HOST', '127.0.0.1', `Where ${c('splicedock demo')} listens. The image sets it to ${c('0.0.0.0')}, because a published port needs that inside a container.`],
    ['SPLICEDOCK_LOG_LEVEL, SPLICEDOCK_LOG_FORMAT', 'info, json', `Win over the ${link('observability.html#logging', 'settings in the YAML')}.`],
    ['OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_HEADERS', 'none', `Where ${link('observability.html#otlp', 'traces')} go.`],
  ]],
  ['Vault', [
    ['VAULT_ADDR', 'none', `The address of Vault, needed for every ${c('vault:')} reference.`],
    ['VAULT_TOKEN', 'none', `The token. Without it the gateway tries AppRole, then the file ${c('~/.vault-token')}, then the service account of the pod.`],
    ['VAULT_ROLE_ID, VAULT_SECRET_ID', 'none', 'The AppRole login.'],
    ['SPLICEDOCK_VAULT_K8S_ROLE', 'splicedock', 'The Vault role for the service account.'],
    ['SPLICEDOCK_SA_TOKEN_PATH', '/var/run/secrets/kubernetes.io/serviceaccount/token', 'The file with the token of the service account.'],
  ]],
  ['Guard, skills and Code Mode', [
    ['SPLICEDOCK_URLHAUS_AUTH_KEY', 'none', `The key for the ${link('guard.html#feeds', 'URLhaus feed')}. You can also save it in the admin UI.`],
    ['SPLICEDOCK_SOURCE_SECRET_<NAME>', 'none', `The key of a ${link('guard.html#manifest', 'custom threat source')}.`],
    ['SPLICEDOCK_DOCKWATCH_STARTER_PACK', 'off', `${c('true')} adds two ready-made ${link('guard.html#feeds', 'threat sources')}.`],
    ['SPLICEDOCK_SKILLS_JUDGE_BASE_URL, SPLICEDOCK_SKILLS_JUDGE_MODEL, SPLICEDOCK_SKILLS_JUDGE_API_KEY', 'none', `The model that ${link('guard.html#llm-judge', 'reads new skills')} and tool manifests. With ${c('SPLICEDOCK_SKILLS_JUDGE_TIMEOUT_MS')} (15000) and ${c('SPLICEDOCK_SKILLS_JUDGE_MAX_CHARS')} (16000) you limit its time and the length of the text.`],
    ['SPLICEDOCK_CODE_MODE_JUDGE', 'off', `The model that ${link('code-mode.html#llm-judge', 'reads scripts')} before they run, with eight more variables.`],
    ['SPLICEDOCK_CODE_MODE_PREFLIGHT, SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES, SPLICEDOCK_CODE_MODE_MOCK_URL, SPLICEDOCK_CODE_MODE_REVIEW_URL', 'off', `The ${link('code-mode.html#http-preflight', 'simulation of a script')} before it runs.`],
  ]],
];

export function selfHostingSections({ terminal, table, paragraph }) {
  const variables = rows => table(['Variable', 'Default', 'What it does'], rows.map(([names, value, text]) =>
    [names.split(', ').map(c).join('<br>'), /^[/\d]/.test(value) ? c(value).replace(/\/(?=\w+[/.])/g, '/<wbr>') : value, text]));
  return [
    ['what', 'What you run', table(['Port', 'Serves', 'Who connects'], [
      ['<code>8788</code>', 'MCP endpoint', 'Agents and MCP clients'],
      ['<code>8789</code>', 'Admin UI, admin API, <code>/metrics</code>, <code>/api/v1/health</code>', 'You, Prometheus, probes'],
    ]) +
      paragraph('State lives in one database. SQLite (the default, <code>/var/splicedock/data/splicedock.db</code>) means a <strong>single replica</strong>. Postgres (<code>SPLICEDOCK_DB_DSN</code>) allows several. Profiles, tokens, approvals, grants, API keys saved in the admin UI and enrolled WebAuthn keys are in that database, so back it up. Skills that you upload, import or let agents learn are files in <code>skills.dirs</code>, and result files are in <code>result_files.dir</code>; back up these directories too if you use them.') +
      paragraph('Secrets stay out of the configuration file. Pass <code>SPLICEDOCK_ADMIN_TOKEN</code> (and, when you use them, <code>SPLICEDOCK_METRICS_TOKEN</code> and <code>SPLICEDOCK_DB_DSN</code>) as environment variables or a Kubernetes Secret.')],
    ['environment', 'Environment variables',
      paragraph('The gateway reads these when it starts. Variables that your own configuration names, such as <code>env:</code> references, come on top.') +
      paragraph('An empty value counts as not set. When the gateway cannot use a value, a warning at the start names the variable and says what applies instead, or the gateway does not start and names it in the error.') +
      paragraph('A line break at the end of a token is dropped, so a Kubernetes Secret that you made from a file works.') +
      ENVIRONMENT.map(([title, rows]) => `<h3>${title}</h3>` + variables(rows)).join('')],
    ['https', 'HTTPS and a reverse proxy',
      paragraph('Serve the admin port over HTTPS before you open it to anything other than <code>localhost</code>. The admin session cookie is always <code>Secure</code>, so a browser does not keep it over plain HTTP and signing in to a remote admin UI over <code>http://</code> does not work. Chrome, Edge and Firefox make an exception for <code>localhost</code> and <code>127.0.0.1</code>. Safari may not: use another browser there, or HTTPS. WebAuthn (strong approval, key enrollment) also needs an HTTPS origin, and <code>server.consent.origin</code> must be exactly that origin.') +
      paragraph('Publish only the proxy. Bind the container ports to loopback (<code>-p 127.0.0.1:8789:8789</code>) or keep them inside the cluster, and let the proxy terminate TLS.') +
      paragraph('<code>POST /mcp</code> accepts JSON-RPC bodies up to <code>server.max_request_bytes</code> (default 8 MiB, allowed 64 KiB to 64 MiB). A larger body gets a 413 and a <code>mcp request failed</code> warning with <code>declared_bytes</code> and <code>limit_bytes</code>. A proxy can refuse the request before that: nginx does so above 1 MiB by default, so set <code>client_max_body_size</code> to at least the gateway\'s limit. If you set a limit in Caddy (<code>request_body max_size</code>), do the same there.') +
      terminal('Caddy (obtains and renews certificates itself)', CADDY) +
      terminal('nginx', NGINX) +
      terminal('Check it', 'curl -fsS https://splicedock.example.com/api/v1/health\n# {"data":{"status":"ok"}}') +
      paragraph('<code>/api/v1/health</code> needs no token and suits load balancer and Kubernetes probes. <code>/metrics</code> is open unless you set <code>SPLICEDOCK_METRICS_TOKEN</code>; set it, or do not route <code>/metrics</code> through the public proxy.') +
      paragraph('Set <code>server.consent.rp_id</code> and <code>origin</code> to the admin hostname. Without them the gateway does not start, unless you set <code>server.consent.enabled: false</code>. Strong approval also needs <code>server.consent.hardware_roots</code> (see <a href="access-policy.html#strong">Strong approval</a>).')],
    ['kubernetes', 'Kubernetes',
      paragraph('A minimal single-replica deployment with SQLite on a volume. Replace the image tag, hostnames and storage class, and replace the placeholder configuration with your own. Do not commit the Secret with a real token; create it with <code>kubectl create secret generic</code> or your secret manager.') +
      terminal('Manifest', K8S) +
      table(['Note', 'Why'], [
        ['<code>fsGroup: 1000</code> with <code>runAsUser: 1000</code>', 'Makes the volume writable. When the pod does not start as root, the image does not change ownership itself.'],
        ['<code>replicas: 1</code>, <code>strategy: Recreate</code>', 'SQLite allows one writer. For several replicas set <code>SPLICEDOCK_DB_DSN</code> in the Secret and drop the data volume.'],
        ['Files the tools need (SSH keys, a kubeconfig)', 'Mount them readable by UID 1000.'],
        ['TLS annotations', 'Add the ones your ingress controller or cert-manager expects.'],
      ])],
    ['backup', 'Back up and restore',
      table(['Item', 'Where it lives'], [
        ['Database', '<code>/var/splicedock/data/splicedock.db</code> (SQLite) or your Postgres database'],
        ['Configuration', '<code>splicedock.yaml</code> (keep it in version control)'],
        ['Skill and result files', 'The directories in <code>skills.dirs</code> and <code>result_files.dir</code>, if you use them'],
        ['Secrets', '<code>SPLICEDOCK_ADMIN_TOKEN</code> and the other variables you pass in (keep them in your secret manager). Keep the same admin token: API keys saved in the admin UI are encrypted with it, and with another token you must enter them again'],
      ]) +
      paragraph('Profile tokens are stored as hashes. After a restore the existing tokens keep working, and the admin token comes from the environment.') +
      paragraph('For SQLite, stop the gateway first so the database is not changing, then copy the volume. The <code>.db</code> file and any <code>-wal</code> / <code>-shm</code> companions must stay together.') +
      terminal('SQLite backup', SQLITE_BACKUP) +
      terminal('SQLite restore', SQLITE_RESTORE) +
      paragraph('In Kubernetes, scale the Deployment to 0, copy the volume contents with a short-lived pod that mounts the claim, then scale back to 1.') +
      paragraph('An SQLite file keeps its size when the gateway deletes old data, and new data fills the free space. To give that space back, compact the file while the gateway is stopped. Make a backup first. The command needs free disk space for a second copy of the data.') +
      terminal('Make an SQLite file smaller', SQLITE_COMPACT) +
      terminal('Postgres', PG_BACKUP) +
      paragraph('Stop the gateway replicas before a Postgres restore. After any restore, check <code>/api/v1/health</code>, sign in to the admin UI and confirm that your profiles, tools and approval history are there and that one existing profile token still connects. Run a restore into a scratch environment now and then, so you know the backup works before you need it.')],
    ['migrate', 'Move SQLite to Postgres from the container',
      paragraph('The image entrypoint always starts the gateway and does not pass arguments on, so run the one-shot command with <code>--entrypoint</code>. Stop the gateway first and back up the database.') +
      terminal('Migrate', MIGRATE) +
      paragraph('Exporting the DSN and passing <code>-e SPLICEDOCK_DB_DSN</code> keeps the password out of the command line. The command copies the data in one transaction and verifies row counts. It refuses a target that already holds data. <code>--force</code> deletes that data and copies the SQLite data in its place. Exit code <code>0</code> means success. Start the gateway with <code>SPLICEDOCK_DB_DSN</code> set; profile tokens keep working.')],
  ];
}
