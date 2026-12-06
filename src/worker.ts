import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
} from "@aws-sdk/client-sqs";

type Job = { jobId: string; payload: string };
type Outcome = "processed" | "duplicate" | "empty";

type WorkerOptions = {
  sqs: SQSClient;
  dynamodb: DynamoDBClient;
  queueUrl: string;
  tableName: string;
  beforeWrite?: (job: Job) => void | Promise<void>;
};

function parseJob(body: string): Job {
  const job: unknown = JSON.parse(body);
  if (!job || typeof job !== "object" ||
      !("jobId" in job) || typeof job.jobId !== "string" || !job.jobId ||
      !("payload" in job) || typeof job.payload !== "string") {
    throw new Error("Expected a jobId and payload");
  }
  return { jobId: job.jobId, payload: job.payload };
}

export async function processNext(options: WorkerOptions): Promise<Outcome> {
  const { sqs, dynamodb, queueUrl, tableName, beforeWrite } = options;
  const { Messages } = await sqs.send(new ReceiveMessageCommand({
    QueueUrl: queueUrl,
    MaxNumberOfMessages: 1,
    WaitTimeSeconds: 1,
  }));
  const message = Messages?.[0];
  if (!message) return "empty";
  if (!message.ReceiptHandle || message.Body === undefined) {
    throw new Error("Received a message without a body or receipt handle");
  }

  const job = parseJob(message.Body);
  await beforeWrite?.(job);

  let outcome: Outcome = "processed";
  try {
    await dynamodb.send(new PutItemCommand({
      TableName: tableName,
      Item: {
        jobId: { S: job.jobId },
        payload: { S: job.payload },
      },
      ConditionExpression: "attribute_not_exists(jobId)",
    }));
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
    outcome = "duplicate";
  }

  await sqs.send(new DeleteMessageCommand({
    QueueUrl: queueUrl,
    ReceiptHandle: message.ReceiptHandle,
  }));
  return outcome;
}
