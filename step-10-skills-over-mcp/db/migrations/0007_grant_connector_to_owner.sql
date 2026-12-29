-- Step 06, Migration 0007: Allow the owner role to assume mcp_connector via SET LOCAL ROLE in tests.
-- This does NOT grant any owner privileges to mcp_connector.
GRANT mcp_connector TO CURRENT_USER;
