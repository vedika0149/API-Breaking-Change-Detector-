# API BREAK — Change Catalog

Every detected API modification is classified deterministically with a stable `change_type`, `severity` (`critical | major | minor | info`), `is_breaking` (`true | false`), `method`, `path`, `location`, `old_value`, `new_value`, and `description`.

---

## 1. Critical (Breaking)

| `change_type` | Description | Example |
| :--- | :--- | :--- |
| `path_removed` | An existing endpoint path was removed. | `/pets` deleted from `paths` |
| `operation_removed` | An HTTP method was removed from an existing path. | `DELETE /pets/{id}` removed |
| `request_param_added_required` | A new required query, header, or cookie parameter was added. | `?tenantId` (`required: true`) added |
| `request_body_added_required` | A required `requestBody` was added where none existed. | `requestBody.required: true` added to `POST /pets` |
| `request_property_added_required` | A new required property was added to a request object schema. | `required: ["sku"]` + `properties.sku` added |
| `response_success_code_removed` | A `2xx` success response status code was removed. | `200` removed from `GET /pets` |
| `response_property_removed` | A previously promised response property was removed. | `properties.ownerEmail` removed from `200` response |
| `property_type_changed_incompatible` | A schema type, nullability, or `oneOf`/`anyOf` variant changed incompatibly. | Request `id` `string` -> `integer`, or response `name` `string` -> `integer` |
| `security_requirement_added` | A security requirement was added or replaced incompatibly. | `security: [{ bearerAuth: [] }]` added to public endpoint |

---

## 2. Major (Breaking)

| `change_type` | Description | Example |
| :--- | :--- | :--- |
| `request_param_became_required` | An existing optional parameter or requestBody became required. | `limit` `required: false` -> `true` |
| `request_property_became_required` | An existing optional request body property became required. | `nickname` added to `required` |
| `request_param_removed` | An existing request parameter or request property was removed. | Query param `filter` removed |
| `request_enum_value_removed` | An allowed enum value was removed from a request schema. | `status` enum `["open","closed"]` -> `["open"]` |
| `request_constraint_tightened` | A request validation constraint became stricter (`min*`, `max*`, `pattern`, `format`). | `maxLength: 100` -> `50` |
| `response_property_became_optional` | A previously required response property became optional. | `id` removed from response `required` |
| `response_enum_value_added` | A new enum value was added to a response schema. | `status` enum adds `"archived"` |
| `response_media_type_removed` | A response content media type was removed. | `application/json` removed from `200` |
| `request_media_type_removed` | A request body media type was removed. | `application/json` removed from `requestBody` |
| `response_success_code_changed` | One `2xx` success status code was replaced by another. | `200` replaced by `201` |

---

## 3. Minor (Non-Breaking)

| `change_type` | Description | Example |
| :--- | :--- | :--- |
| `path_added` | A new endpoint path was added. | `/vaccines` added |
| `operation_added` | A new HTTP method was added to an existing path. | `PATCH /pets/{id}` added |
| `request_param_added_optional` | A new optional request parameter was added. | `?includeInactive` (`required: false`) added |
| `request_property_added_optional` | A new optional property was added to a request schema. | `properties.nickname` (not in `required`) |
| `response_property_added` | A new property was added to a response schema. | `properties.createdAt` added to `200` |
| `response_code_added` | A new response status code was added. | `429` or `202` added |
| `request_enum_value_added` | A new allowed enum value was added to a request schema. | `role` enum adds `"viewer"` |
| `constraint_relaxed` | A constraint was relaxed (or response enum narrowed / param became optional). | `maxLength: 50` -> `100` |
| `deprecated_added` | An operation was marked `deprecated: true`. | `deprecated: true` added to `GET /v1/pets` |
| `operation_id_changed` | `operationId` changed (non-breaking at HTTP level, may affect generated SDKs). | `getPets` -> `listPets` |

---

## 4. Info (Non-Breaking)

| `change_type` | Description | Example |
| :--- | :--- | :--- |
| `description_changed` | Documentation `description` changed. | `info.description` or property `description` edited |
| `summary_changed` | Operation `summary` changed. | `GET /pets` `summary` edited |
| `example_changed` | Schema `example` changed. | `Pet.example` updated |
| `tags_changed` | Root or operation `tags` changed. | `tags: ["pets"]` -> `["animals"]` |
| `server_changed` | `servers` (or Swagger 2.0 `host`/`basePath`) changed. | `https://api.v1` -> `https://api.v2` |
| `path_param_renamed` | Path template parameter renamed while keeping template shape. | `/users/{id}` -> `/users/{userId}` |
| `title_version_changed` | `info.title` or `info.version` metadata changed. | `1.0.0` -> `1.1.0` |

---

## 5. Known Engine Limitations

- **Unsupported OpenAPI 3.1 / JSON Schema 2020-12 features:** `discriminator` mapping semantics, `callbacks`, `webhooks`, `not`, `if`/`then`/`else`, `patternProperties`, and `dependentRequired` are not deeply diffed.
- **Parameter serialization styles:** `style` and `explode` differences on query/path parameters are not compared.
- **Security scheme internals:** Compares security requirement scheme names, not OAuth2 scopes or flow URLs.
- **Change & value caps:** Comparisons exceeding `COMPARISON_MAX_CHANGES` (default `5000`) truncate stored `changes` rows (`truncated: true`) while still reporting exact total counts; `old_value` / `new_value` payloads larger than ~2 KB are truncated with `{ _truncated: true, preview }`.
