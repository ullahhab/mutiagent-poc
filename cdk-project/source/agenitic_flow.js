const {
  APIGatewayClient,
  GetRestApisCommand,
  GetResourcesCommand,
} = require('@aws-sdk/client-api-gateway');
 
const client = new APIGatewayClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
 

async function getAllApis() {
  const apis = [];
  let position;
 
  do {
    const output = await client.send(new GetRestApisCommand({ limit: 500, position }));
    if (output.items?.length) apis.push(...output.items);
    position = output.position;
  } while (position);
 
  return apis;
}
 

async function getResourcesForApi(apiId) {
  const resources = [];
  let position;
 
  do {
    const output = await client.send(new GetResourcesCommand({ restApiId: apiId, limit: 500, position }));
    if (output.items?.length) resources.push(...output.items);
    position = output.position;
  } while (position);
 
  return resources;
}
 

async function getAllApiResources() {
  const apis = await getAllApis();
  console.log(`Found ${apis.length} API(s)\n`);
 
  const results = [];
 
  for (const api of apis) {
    const resources = await getResourcesForApi(api.id);
 
    results.push({
      apiId:     api.id,
      apiName:   api.name,
      resources: resources.map((r) => ({
        resourceId:   r.id,
        path:         r.path,
        httpMethods:  r.resourceMethods ? Object.keys(r.resourceMethods) : [],
      })),
    });
 
    console.log(`API: ${api.name} (${api.id})`);
    resources.forEach((r) => {
      const methods = r.resourceMethods ? Object.keys(r.resourceMethods).join(', ') : 'none';
      console.log(`  ${r.path}  [${methods}]`);
    });
    console.log();
  }
 
  return results;
}
