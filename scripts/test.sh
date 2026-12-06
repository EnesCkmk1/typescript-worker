#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
work_dir=$(mktemp -d)
emulator_pid=
cleanup() {
  local status=$?
  if [[ -n "$emulator_pid" ]]; then
    kill "$emulator_pid" 2>/dev/null || true
    wait "$emulator_pid" 2>/dev/null || true
  fi
  if [[ "$status" != 0 && -f "$work_dir/emulator.log" ]]; then
    tail -n 25 "$work_dir/emulator.log" >&2
  fi
  rm -rf "$work_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

npm run build
echo "Starting AWS Emulator on loopback"
aws-emulator --port 0 --auth off --telemetry off > "$work_dir/emulator.log" 2>&1 &
emulator_pid=$!

startup=
for (( attempt=0; attempt<150; attempt++ )); do
  startup=$(awk '/"emulator server information"/ { print; exit }' "$work_dir/emulator.log")
  if [[ -n "$startup" ]]; then
    break
  fi
  kill -0 "$emulator_pid" 2>/dev/null || break
  sleep 0.2
done
if [[ -z "$startup" ]]; then
  echo "AWS Emulator did not report a ready endpoint" >&2
  exit 1
fi

EMULATOR_ENDPOINT=$(node -p 'JSON.parse(process.argv[1]).fields.endpoint_url' "$startup")
ca_file=$(node -p 'JSON.parse(process.argv[1]).fields.ca_file' "$startup")
export EMULATOR_ENDPOINT
export NODE_EXTRA_CA_CERTS="$ca_file"
export AWS_EC2_METADATA_DISABLED=true
export AWS_CA_BUNDLE="$ca_file"
export TF_IN_AUTOMATION=true

cp infra/*.tf infra/.terraform.lock.hcl "$work_dir/"
tf=(terraform "-chdir=$work_dir")
echo "Provisioning SQS and DynamoDB with Terraform"
"${tf[@]}" init -input=false -no-color -lockfile=readonly
"${tf[@]}" apply -input=false -auto-approve -no-color \
  -var="endpoint=$EMULATOR_ENDPOINT" -var="ca_file=$ca_file"

QUEUE_URL=$("${tf[@]}" output -raw queue_url)
TABLE_NAME=$("${tf[@]}" output -raw table_name)
export QUEUE_URL TABLE_NAME
node --test --test-reporter=spec dist/test/worker.integration.js
