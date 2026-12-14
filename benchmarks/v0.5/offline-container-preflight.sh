# Loaded by the offline Docker runners as part of the container command.
blocked() { printf "BLOCKED: container preflight: %s\n" "$1" >&2; exit 2; }
actual_uid=$(id -u) || blocked "could not read the container UID"
test "$actual_uid" = 65532 || blocked "expected UID 65532, got $actual_uid"
# Some Linux hosts expose inactive kernel tunnel interfaces even in an
# isolated namespace. Inspect flags and routing instead of sysfs names alone.
interfaces=$(awk 'NR > 2 { sub(/:.*/, ""); gsub(/^[[:space:]]+/, ""); print }' /proc/net/dev) ||
  blocked "could not list network interfaces in the container namespace"
test -n "$interfaces" || blocked "the container network interface list is empty"
loopback_up=false
while IFS= read -r interface; do
  [[ "$interface" =~ ^[[:alnum:]_.-]+$ ]] || blocked "could not interpret an interface name"
  IFS= read -r flags < "/sys/class/net/$interface/flags" || blocked "could not read flags for $interface"
  [[ "$flags" =~ ^0x[[:xdigit:]]{1,8}$ ]] || blocked "could not interpret flags for $interface"
  if (( flags & 1 )); then
    test "$interface" = lo || blocked "a non-loopback interface is up: $interface"
    loopback_up=true
  fi
done <<< "$interfaces"
"$loopback_up" || blocked "loopback is unavailable"
awk 'NR > 1 && NF && $1 != "lo" { exit 1 }' /proc/net/route ||
  blocked "found an IPv4 route outside loopback or could not read the route table"
if test -e /proc/net/ipv6_route; then
  awk 'NF && $NF != "lo" { exit 1 }' /proc/net/ipv6_route ||
    blocked "found an IPv6 route outside loopback or could not read the route table"
fi
node -e 'const interfaces = require("node:os").networkInterfaces();
  if (Object.entries(interfaces).some(([name, addresses]) => name !== "lo" && addresses.length)) process.exit(1);' ||
  blocked "found a non-loopback address or could not inspect addresses"
test ! -S /var/run/docker.sock || blocked "Docker socket is visible inside the container"
grep -Eq "^CapEff:[[:space:]]*0+$" /proc/self/status || blocked "effective capabilities are nonzero or cannot be verified"
grep -Eq "^NoNewPrivs:[[:space:]]*1$" /proc/self/status || blocked "no-new-privileges could not be verified"
awk '$5 == "/" && $6 ~ /^ro(,|$)/ { ok = 1 } END { exit !ok }' /proc/self/mountinfo ||
  blocked "the root mount could not be verified as read-only"
printf "%s\n" "Container preflight passed: nonroot, loopback only, read-only root, no effective capabilities."
