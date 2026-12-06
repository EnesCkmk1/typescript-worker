# TypeScript Worker

[![Integration](https://github.com/EnesCkmk1/typescript-worker/actions/workflows/integration.yml/badge.svg)](https://github.com/EnesCkmk1/typescript-worker/actions/workflows/integration.yml)

Test an SQS worker end to end on [AWS Emulator](https://github.com/aws/aws-emulator). Terraform provisions a fresh queue and table, then the TypeScript worker processes jobs through the AWS SDK. The same command runs locally and in GitHub Actions without an AWS account.

## Demo

[![Terminal demo of Terraform provisioning and all three passing worker scenarios](docs/demo.gif)](docs/demo.mp4)

[Watch the MP4 demo](docs/demo.mp4).

[View the GitHub Actions run behind the demo](https://github.com/EnesCkmk1/typescript-worker/actions/runs/47642328427).

## Message flow

```mermaid
sequenceDiagram
    participant Q as Amazon SQS
    participant W as TypeScript worker
    participant D as DynamoDB
    W->>Q: Receive a job
    Q-->>W: Job and receipt handle
    W->>D: Put item if job ID is absent
    alt New job
        D-->>W: Item stored
    else Job already stored
        D-->>W: Conditional check failed
    end
    W->>Q: Delete message using receipt handle
    alt Acknowledgement succeeds
        Q-->>W: Message removed
    else Acknowledgement fails
        Note over Q,W: Job is eligible for redelivery after the visibility timeout
    end
```

## Run it

On Linux, including WSL2, install Node.js 22+, Make, Terraform 1.12.2 and [AWS Emulator 1.0.813](https://docs.aws.amazon.com/emulator/latest/userguide/versioning.html). For Debian or Ubuntu on x86-64:

```bash
curl -fsSLo /tmp/aws-emulator.deb \
  https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/aws-emulator_1.0.813-1_amd64.deb
sudo apt-get install -y /tmp/aws-emulator.deb
```

From the repository root:

```bash
npm ci
make test
```

The test runner starts the emulator on a free loopback port and trusts its generated CA. Terraform uses an isolated state directory and points both service endpoints at that instance. The runner stops the emulator and removes the temporary state when it exits.

## What the tests prove

| Scenario | Expected behavior |
| --- | --- |
| New job | The worker stores the payload in DynamoDB and acknowledges the SQS message. |
| Duplicate job ID | A conditional write preserves the original payload. The worker acknowledges the duplicate. |
| Failure before the write | The worker leaves the message unacknowledged. After the visibility timeout, it processes the retried message and persists the payload. |
| Failure after the write | If deleting the message fails, redelivery takes the duplicate path, preserves the stored payload and acknowledges the job. |

The worker exposes one polling iteration so the tests can observe each step. The short visibility timeout is for the test suite. A deployed worker needs a timeout sized for its processing time and a dead-letter queue for jobs that repeatedly fail.
