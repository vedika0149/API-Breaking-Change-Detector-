import express from 'express';

// Default 1 MB JSON body limit for standard API endpoints.
// OpenAPI/Swagger specification uploads use multipart/form-data (multer), not JSON bodies.
export const defaultJsonBodyParser = express.json({ limit: '1mb' });
