import * as cdk from 'aws-cdk-lib';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import { Construct } from 'constructs';

// import * as sqs from 'aws-cdk-lib/aws-sqs';

export class CdkProjectStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const dlq = new sqs.Queue(this, 'MyQueueDLQ', {
      queueName: 'my-api-queue-dlq',
      retentionPeriod: cdk.Duration.days(14),
    });

    const queue = new sqs.Queue(this, 'MyQueue', {
      queueName: 'my-api-queue',
      visibilityTimeout: cdk.Duration.seconds(120), // must be >= Lambda timeout
      retentionPeriod: cdk.Duration.days(4),
      deadLetterQueue: {
        queue: dlq,
        maxReceiveCount: 3,
      },
    });

    const ticketLambda = new lambda.Function(this, 'TicketProcessor', {
      functionName: 'agentic-lambda-regulator',
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'ticketProcessor.handler',
      code: lambda.Code.fromAsset('source'),
      timeout: cdk.Duration.seconds(60),
      memorySize: 512,
      environment: {
        SN_INSTANCE: "dev286019.service-now.com",
        SN_USER: "admin",
        SN_PASS: "oyU4MfCs$/R5"
      },
    });


    ticketLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: [
        `arn:aws:bedrock:us-west-2::foundation-model/amazon.nova-micro-v1:0`,
        `arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-micro-v1:0`,
        `arn:aws:bedrock:us-east-2::foundation-model/amazon.nova-micro-v1:0`,
        `arn:aws:bedrock:us-west-2:${this.account}:inference-profile/us.amazon.nova-micro-v1:0`,
        `arn:aws:bedrock:us-east-1:${this.account}:inference-profile/us.amazon.nova-micro-v1:0`,
        `arn:aws:bedrock:us-east-2:${this.account}:inference-profile/us.amazon.nova-micro-v1:0`
      ],
    }));
    // ticketLambda.addToRolePolicy(new iam.PolicyStatement({
    //   effect: iam.Effect.ALLOW,
    //   actions: [
    //     'apigateway:GET'
    //   ],
    //   resources: [
    //     `arn:aws:apigateway:${this.region}::/restapis`,
    //     `arn:aws:apigateway:${this.region}::/restapis/*`,
    //     `arn:aws:execute-api:${this.region}:${this.account}:*`,
    //   ],
    // }));

    // ticketLambda.addToRolePolicy(new iam.PolicyStatement({
    //   effect: iam.Effect.ALLOW,
    //   actions: [
    //     'logs:GetLogEvents',
    //     'logs:FilterLogEvents',
    //     'logs:DescribeLogGroups',
    //     'logs:DescribeLogStreams',
    //   ],
    //   resources: [
    //     `arn:aws:logs:${this.region}:${this.account}:log-group:*`,
    //     `arn:aws:logs:${this.region}:${this.account}:log-group:*:log-stream:*`,
    //   ],
    // }));


    ticketLambda.addEventSource(new lambdaEventSources.SqsEventSource(queue, {
      batchSize: 1,         // process one ticket at a time
      maxConcurrency: 5,    // max parallel Lambda invocations
    }));


    const apiGwRole = new iam.Role(this, 'ApiGwSqsRole', {
      assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
    });
    queue.grantSendMessages(apiGwRole);


    const api = new apigateway.RestApi(this, 'MyApi', {
      restApiName: 'my-sqs-api',
      description: 'PUT → SQS → Lambda → Bedrock',
      deployOptions: { stageName: 'prod' },
    });

    const sqsIntegration = new apigateway.AwsIntegration({
      service: 'sqs',
      path: `${cdk.Aws.ACCOUNT_ID}/${queue.queueName}`,
      integrationHttpMethod: 'POST',
      options: {
        credentialsRole: apiGwRole,
        requestParameters: {
          'integration.request.header.Content-Type':
            "'application/x-www-form-urlencoded'",
        },
        requestTemplates: {
          'application/json':
            'Action=SendMessage&MessageBody=$util.urlEncode($input.body)',
          'application/x-www-form-urlencoded':
            'Action=SendMessage&MessageBody=$util.urlEncode($input.body)',
        },
        passthroughBehavior: apigateway.PassthroughBehavior.WHEN_NO_TEMPLATES,
        integrationResponses: [
          {
            statusCode: '200',
            responseParameters: {
              'method.response.header.Access-Control-Allow-Origin': "'*'",
            },
            responseTemplates: {
              'application/json': JSON.stringify({ message: 'Message queued' }),
            },
          },
          {
            statusCode: '400',
            selectionPattern: '4\\d{2}',
            responseParameters: {
              'method.response.header.Access-Control-Allow-Origin': "'*'",
            },
            responseTemplates: {
              'application/json': JSON.stringify({ message: 'Bad request' }),
            },
          },
        ],
      },
    });

    const messages = api.root.addResource('messages', {
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: ['PUT', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'X-Amz-Date', 'Authorization', 'X-Api-Key'],
      },
    });

    messages.addMethod('PUT', sqsIntegration, {
      methodResponses: [
        {
          statusCode: '200',
          responseParameters: {
            'method.response.header.Access-Control-Allow-Origin': true,
          },
        },
        {
          statusCode: '400',
          responseParameters: {
            'method.response.header.Access-Control-Allow-Origin': true,
          },
        },
      ],
    });


    new cdk.CfnOutput(this, 'ApiEndpoint', {
      value: `${api.url}messages`,
      description: 'PUT to this URL',
    });
    new cdk.CfnOutput(this, 'QueueUrl', {
      value: queue.queueUrl,
    });
    new cdk.CfnOutput(this, 'LambdaName', {
      value: ticketLambda.functionName,
    });
  }
}
