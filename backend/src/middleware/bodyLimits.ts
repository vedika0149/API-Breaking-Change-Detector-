import express from 'express';

// Default 1 MB JSON body limit for standard API endpoints
export const defaultJsonBodyParser = express.json({ limit: '1mb' });

// Reserved 5 MB JSON body limit for OpenAPI/Swagger specification upload routes
export const specUploadJsonBodyParser = express.json({ limit: '5mb' });
