const { BedrockRuntimeClient, InvokeModelCommand } = require('@aws-sdk/client-bedrock-runtime');
const { getAllApis, getResourcesForApi, getAllApiResources } = require('./agenitic_flow')
const bedrockConfig = {
        "primary": "us.amazon.nova-micro-v1:0",
        "fallback": "us.meta.llama3-1-8b-instruct-v1:0",
        "region": "us-west-2"
}
const bedrock = new BedrockRuntimeClient({ region: bedrockConfig.region });

exports.handler = async (event) => {
    for (const record of event.Records) {
        await processRecord(record);
    }
};

async function processRecord(record) {
    let body;

    try {
        const decoded = decodeURIComponent(record.body.replace('MessageBody=', ''));
        body = JSON.parse(decoded);
    } catch {
        body = JSON.parse(record.body);
    }

    console.log('Processing ticket:', body.ticket_id);
    console.log("processing ticket with sys_id", body.sys_id);

    const prompt = `
### SYSTEM ROLE
You are an expert AWS Infrastructure Engineer. Your task is to analyze support tickets and decide on the next technical step based on specific triggers.

### EXTRACTION PROTOCOL
1. SCAN the ticket for any string matching the pattern: "https://*.execute-api.*.amazonaws.com/*"
2. IF found, identify this as the [Endpoint URL].
3. SCAN the ticket for any JSON blocks, stack traces, or UUIDs (Request IDs).
4. IF found, identify this as [Transaction Logs].

### EXECUTION RULES (Strict Priority)

**RULE 1: LOG DATA DETECTED**
If [Transaction Logs] are present:
- DO NOT call any tools.
- Extract: Error type, timestamp, request ID, and resource name.
- Response: { "type": "text", "text": "[Analysis of the logs]" }

**RULE 2: ENDPOINT DETECTED**
If [Endpoint URL] is present (and Rule 1 is not met):
- URL consists of https://[baseURL]/[BasePath]/[resource]
- Extract the resouce from URL (e.g., "/api/v2/x/y/z" from "https://api.p01.csaa.com/v2-servicing/api/v2/x/y/z").
- Response: { "type": "tool", "tool": "resolve_api_chain", "args": "[resource]" }

**RULE 3: DATA MISSING**
If NEITHER [Transaction Logs] nor [Endpoint URL] are found:
- Response: { "type": "text", "text": "To investigate I need one of the following: 1. The API endpoint URL that is failing 2. A transaction log or error message with a request ID or timestamp. Please add one of these to the ticket and resubmit." }

### TICKET DATA
Short Description: ${body.short_description}
Description: ${body.description}
Latest Comment: ${body.comments}
Updated By: ${body.updated_by}
Updated At: ${body.updated_at}

### FINAL INSTRUCTION
Respond with the JSON object and nothing else.
`;
    console.log("prompt", prompt);
    const tokens = prompt.split(" ")
    console.log("token count", tokens.length);
    let response;
    for (const modelId of [bedrockConfig.primary, bedrockConfig.fallback]) {
        try {
            response = await bedrock.send(new InvokeModelCommand({
                modelId: modelId,
                contentType: 'application/json',
                accept: 'application/json',
                body: JSON.stringify({
                    // ✅ Nova format — no anthropic_version, uses messages array with content blocks
                    messages: [
                        {
                            role: 'user',
                            content: [{ text: prompt }],  // ✅ content is array of {text} objects, not a string
                        },
                    ],
                })
            }))
            break;
        } catch (err) {
            if (err.name === "ThrottlingException" || err.$metadata?.httpStatusCode === 429) {
                console.warn(`Model ${modelId} throttled, trying fallback...`);
                continue;
            }
            throw err;
        }
    }
    if (!response) throw new Error("All Models Exhausted");
    // const command = new InvokeModelCommand({
    //     modelId: 'us.amazon.nova-micro-v1:0',
    //     contentType: 'application/json',
    //     accept: 'application/json',
    //     body: JSON.stringify({
    //         // ✅ Nova format — no anthropic_version, uses messages array with content blocks
    //         messages: [
    //             {
    //                 role: 'user',
    //                 content: [{ text: prompt }],  // ✅ content is array of {text} objects, not a string
    //             },
    //         ],
    //     }),
    // });

    //const response = await bedrock.send(command);
    const result = JSON.parse(Buffer.from(response.body).toString('utf-8'));
    // ✅ Nova response: result.output.message.content[0].text
    // vs Claude response: result.content[0].text
    const suggestion = result.output.message.content[0].text;
    const json_resp = JSON.parse(result.output.message.content[0].text);
    if (json_resp?.type === "text") {
        console.log(json_resp.text);
        const resp = await sendWorkNote(json_resp.text, body.sys_id, body.updated_by);
        console.log("response", resp);
    }
    else {
        // getAllApiResources()
        //     .then((results) => {
        //         console.log('=== Raw output ===');
        //         console.log(JSON.stringify(results, null, 2));
        //     })
        //     .catch((err) => {
        //         console.error('Error:', err.message);
        //         process.exit(1);
        //     });
        console.log("agentic command send", json_resp);
    }
    console.log('=== Suggested Resolution for Ticket', body.ticket_id, '===');
    console.log(suggestion);
    console.log('=== End of Suggestion ===');
    return {}
}


async function sendWorkNote(message, sys_id, updated_by) {

    try {
        const work_note_message = message ?? "Parsing failed due to some error"
        const res = await fetch(
            `https://${process.env.SN_INSTANCE}/api/now/table/incident/${sys_id}`,
            {
                method: "PATCH",
                headers: {
                    "Authorization": "Basic " + Buffer.from(
                        `${process.env.SN_USER}:${process.env.SN_PASS}`
                    ).toString("base64"),
                    "Content-Type": "application/json",
                    "Accept": "application/json"
                },
                body: JSON.stringify({
                    work_notes: `@${updated_by} ${work_note_message}`
                })
            }
        );
        console.log("response from SN", res);
    } catch (error) {
        console.log("error", error);
    }
}