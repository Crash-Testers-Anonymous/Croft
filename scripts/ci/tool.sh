#!/usr/bin/env bash
# Installs pinned command line tools for a GitHub Actions job: scripts/ci/tool.sh <name>...
# Each download is checked against the SHA-256 here, so a replaced file is refused.
set -euo pipefail

bin="$RUNNER_TEMP/bin"
mkdir -p "$bin"
echo "$bin" >>"$GITHUB_PATH"
gh=https://github.com

for name in "$@"; do
  case "$name" in
    actionlint) url=$gh/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
      sha=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 ;;
    cosign) url=$gh/sigstore/cosign/releases/download/v3.1.3/cosign-linux-amd64
      sha=4629c757b7618056f8ddd7e2625ae9fdd94c0372a65049520bc7d9df9efc7f71 ;;
    gitleaks) url=$gh/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
      sha=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    hadolint) url=$gh/hadolint/hadolint/releases/download/v2.15.1/hadolint-linux-x86_64
      sha=c7187db94eeeeca956519a6af171adc31453941a1e777961f6e680f697c8c507 ;;
    oras) url=$gh/oras-project/oras/releases/download/v1.3.4/oras_1.3.4_linux_amd64.tar.gz
      sha=f27adb935022d94df8dc77719c322dda592c78a0d57a6f7dcdd8d900b248c454 ;;
    trivy) # the one tool that also runs on ARM machines
      url=$gh/aquasecurity/trivy/releases/download/v0.75.0/trivy_0.75.0_Linux-64bit.tar.gz
      sha=c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f
      if [ "$(uname -m)" = aarch64 ]; then
        url=${url/64bit/ARM64}
        sha=a1ee9f6ffb7d112b64ff726a2a0717c21175c1114361391f4a132956751a13b3
      fi ;;
    *) echo "::error::unknown tool $name"; exit 1 ;;
  esac
  file=$(mktemp)
  curl -fsSL --retry 3 -o "$file" "$url"
  echo "$sha  $file" | sha256sum -c --quiet -
  case "$url" in
    *.tar.gz) tar -xzf "$file" -C "$bin" "$name" ;;
    *) install -m 0755 "$file" "$bin/$name" ;;
  esac
  rm -f "$file"
  echo "installed $name"
done
