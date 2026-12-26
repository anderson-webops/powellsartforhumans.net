# Test environment only. The release runs directly under Node on the host.
FROM node@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1
RUN set -eu; \
    if ! command -v python3; then \
      apt-get update; \
      apt-get install --no-install-recommends -y python3; \
      rm -rf /var/lib/apt/lists/*; \
    fi; \
    test "$(node --version)" = v26.13.1; \
    python3 -c 'import hashlib; assert hasattr(hashlib, "file_digest")'; \
    rm -rf /usr/local/lib/node_modules; \
    rm -f /usr/local/bin/npm /usr/local/bin/npx
ENTRYPOINT ["python3", "-B", "/harness/scripts/accept-runtime.py", "/release"]
