# smsai install-and-task sandbox. Built by sandbox.sh; credentials are never baked in.
ARG BASE_IMAGE=node:24-bookworm
FROM ${BASE_IMAGE}

ARG CLAUDE_VERSION=latest
ARG CODEX_VERSION=latest
ARG COPILOT_VERSION=latest
ARG OPENCODE_VERSION=latest
ARG INSTALL_DEPS=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends ripgrep jq less procps ca-certificates \
 && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-fund --no-audit \
      "@anthropic-ai/claude-code@${CLAUDE_VERSION}" \
      "@openai/codex@${CODEX_VERSION}" \
      "@github/copilot@${COPILOT_VERSION}" \
      "opencode-ai@${OPENCODE_VERSION}" \
 && npm cache clean --force

# Project and its dependencies come first so a new smsai build reuses these cached layers.
COPY create-fixture.sh /opt/sandbox/create-fixture.sh
COPY project.tar /opt/sandbox/project.tar
# /auth is where the smsai-sandbox-auth volume mounts; owning it here lets the volume start owned by node.
RUN mkdir -p /work /results /auth && chown node:node /work /results /auth

USER node
ENV HOME=/home/node
WORKDIR /work

# Project copy with a baseline commit, so each run's changes are `git diff sandbox-baseline`.
RUN mkdir /work/project \
 && tar -xf /opt/sandbox/project.tar -C /work/project \
 && git -C /work/project init -q \
 && git -C /work/project add -A \
 && git -C /work/project -c user.name='smsai sandbox' -c user.email='sandbox@example.invalid' \
      -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm 'Sandbox baseline' \
 && git -C /work/project tag sandbox-baseline \
 && bash /opt/sandbox/create-fixture.sh /work/fixture >/dev/null \
 && git -C /work/fixture tag sandbox-baseline

RUN if [ "$INSTALL_DEPS" = 1 ]; then \
      cd /work/project && \
      if [ -f yarn.lock ]; then yarn install --frozen-lockfile --non-interactive \
        || { echo 'WARN: yarn.lock does not match package.json; installing without --frozen-lockfile'; yarn install --non-interactive; }; \
      elif [ -f pnpm-lock.yaml ]; then npx --yes pnpm@9 install --frozen-lockfile; \
      elif [ -f package-lock.json ]; then npm ci --no-fund --no-audit; \
      elif [ -f package.json ]; then npm install --no-fund --no-audit; fi; \
    fi

USER root
COPY smsai.tgz /opt/sandbox/smsai.tgz
RUN npm install -g --no-fund --no-audit /opt/sandbox/smsai.tgz
COPY entry.sh /usr/local/bin/sandbox-entry
RUN chmod 0755 /usr/local/bin/sandbox-entry

USER node
# Folder trust is not a secret: Copilot repo hooks and Codex project hooks load only in trusted folders.
RUN mkdir -p ~/.copilot ~/.codex ~/.claude ~/.local/share/opencode \
 && printf '{\n  "trustedFolders": ["/work/project", "/work/fixture"]\n}\n' > ~/.copilot/config.json \
 && printf '[projects."/work/project"]\ntrust_level = "trusted"\n\n[projects."/work/fixture"]\ntrust_level = "trusted"\n' > ~/.codex/config.toml \
 && printf '{"hasCompletedOnboarding":true,"projects":{"/work/project":{"hasTrustDialogAccepted":true},"/work/fixture":{"hasTrustDialogAccepted":true}}}\n' > ~/.claude.json

COPY sandbox-meta.json /opt/sandbox/sandbox-meta.json
ENTRYPOINT ["/usr/local/bin/sandbox-entry"]
CMD ["shell"]
