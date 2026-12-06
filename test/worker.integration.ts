import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { processNext } from "../src/worker.js";

function required(name: string): string {
  const value = process.env[name];
  assert.ok(value, `Missing ${name}. Run make test.`);
  return value;
}

const endpoint = required("EMULATOR_ENDPOINT");
const queueUrl = required("QUEUE_URL");
const tableName = required("TABLE_NAME");
assert.match(endpoint, /^https:\/\/127\.0\.0\.1:[0-9]+$/);
const config = {
  endpoint,
  region: "us-east-1",
  credentials: { accessKeyId: "emulator", secretAccessKey: "emulator" },
};
const sqs = new SQSClient({ ...config, useQueueUrlAsEndpoint: false });
const dynamodb = new DynamoDBClient(config);
const worker = { sqs, dynamodb, queueUrl, tableName };

async function send(jobId: string, payload: string) {
  await sqs.send(new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify({ jobId, payload }),
  }));
}

async function read(jobId: string) {
  const { Item } = await dynamodb.send(new GetItemCommand({
    TableName: tableName,
    Key: { jobId: { S: jobId } },
    ConsistentRead: true,
  }));
  return Item?.payload?.S;
}

async function waitForRedelivery() {
  let result = await processNext(worker);
  const deadline = Date.now() + 10_000;
  while (result === "empty" && Date.now() < deadline) {
    result = await processNext(worker);
  }
  return result;
}

test("SQS to DynamoDB worker", async (t) => {
  t.after(() => {
    sqs.destroy();
    dynamodb.destroy();
  });

  await t.test("persists an SQS job and acknowledges it", async () => {
    await send("invoice-001", "original payload");
    assert.equal(await processNext(worker), "processed");
    assert.equal(await read("invoice-001"), "original payload");
    assert.equal(await processNext(worker), "empty");
  });

  await t.test("acknowledges duplicates and preserves the original item", async () => {
    await send("invoice-001", "duplicate payload");
    assert.equal(await processNext(worker), "duplicate");
    assert.equal(await read("invoice-001"), "original payload");
    await delay(3100);
    assert.equal(await processNext(worker), "empty");
  });

  await t.test("retries the same job after a failure before write", async () => {
    await send("invoice-002", "retry payload");
    await assert.rejects(processNext({
      ...worker,
      beforeWrite() { throw new Error("injected failure before write"); },
    }), /injected failure before write/);
    assert.equal(await read("invoice-002"), undefined);

    assert.equal(await waitForRedelivery(), "processed");
    assert.equal(await read("invoice-002"), "retry payload");
    await delay(3100);
    assert.equal(await processNext(worker), "empty");
  });

  await t.test("preserves the write when SQS acknowledgement fails", async () => {
    await send("invoice-003", "persisted before acknowledgement");
    const middlewareName = "failAcknowledgement";
    sqs.middlewareStack.add(
      (next, context) => async (args) => {
        if (context.commandName === "DeleteMessageCommand") {
          throw new Error("injected acknowledgement failure");
        }
        return next(args);
      },
      { name: middlewareName, step: "initialize" },
    );
    try {
      await assert.rejects(processNext(worker), /injected acknowledgement failure/);
      assert.equal(await read("invoice-003"), "persisted before acknowledgement");
    } finally {
      sqs.middlewareStack.remove(middlewareName);
    }

    assert.equal(await waitForRedelivery(), "duplicate");
    assert.equal(await read("invoice-003"), "persisted before acknowledgement");
    await delay(3100);
    assert.equal(await processNext(worker), "empty");
  });
});
