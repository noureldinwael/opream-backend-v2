'use strict';

// Builds docs/openapi.json from the live route table. Paths, methods, path parameters and auth are generated.
// Request and response schemas are NOT generated: add them by hand before publishing the spec.
const fs = require('fs');
const path = require('path');
const router = require('../src/routes');

const PUBLIC = /^\/api\/(auth\/|certificates\/verify\/)/;

function toOpenApi() {
  const paths = {};
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const full = `/api${layer.route.path}`;
    const oaPath = full.replace(/:(\w+)/g, '{$1}');
    paths[oaPath] = paths[oaPath] || {};
    const tag = full.split('/')[2] || 'root';
    const params = [...oaPath.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    for (const method of Object.keys(layer.route.methods)) {
      const op = {
        tags: [tag],
        summary: `${method.toUpperCase()} ${oaPath}`,
        operationId: `${method}_${oaPath.replace(/[^a-zA-Z0-9]+/g, '_')}`,
        parameters: params,
        responses: {
          200: { description: 'OK' },
          400: { description: 'Validation error' },
          401: { description: 'Not authenticated' },
          403: { description: 'Role not allowed' },
          404: { description: 'Not found or outside your scope' },
          409: { description: 'Conflict or invalid state' },
        },
      };
      if (!PUBLIC.test(full)) op.security = [{ bearerAuth: [] }];
      paths[oaPath][method] = op;
    }
  }
  return {
    openapi: '3.0.3',
    info: { title: 'Training Management API', version: '1.0.0', description: 'Generated from the route table. Schemas are not included yet.' },
    servers: [{ url: '/' }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths,
  };
}

module.exports = { toOpenApi };

if (require.main === module) {
  const out = path.resolve(__dirname, '../docs/openapi.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(toOpenApi(), null, 2));
  console.log(`wrote ${out}`);
}
