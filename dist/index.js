#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, } from '@modelcontextprotocol/sdk/types.js';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import { promisify } from 'util';
const execAsync = promisify(exec);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// In-memory storage for lists
const lists = new Map();
// Generate unique ID
function generateId() {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}
// Sanitize filename
function sanitizeFilename(name) {
    return name.replace(/[^a-zA-Z0-9.-]/g, '_');
}
// Create a new list
async function createList(items) {
    const listId = generateId();
    lists.set(listId, {
        items,
        createdAt: Date.now(),
    });
    return listId;
}
// Get list items
async function getList(listId) {
    const list = lists.get(listId);
    if (!list)
        return null;
    return list.items;
}
// Update list items
async function updateList(listId, items) {
    const list = lists.get(listId);
    if (!list)
        return false;
    list.items = items;
    return true;
}
// Delete list
async function deleteList(listId) {
    return lists.delete(listId);
}
// List all lists
async function listLists() {
    return Array.from(lists.entries()).map(([id, list]) => ({
        id,
        itemCount: list.items.length,
    }));
}
// Execute shell command across list
async function runShellAcrossList(listId, command, batchSize = 10) {
    const list = lists.get(listId);
    if (!list) {
        throw new Error(`List ${listId} not found`);
    }
    const runId = generateId();
    const resultsDir = path.join(process.env.TMPDIR || '/tmp', 'par5-mcp-results', runId);
    await fs.mkdir(resultsDir, { recursive: true });
    const results = [];
    // Process in batches
    for (let i = 0; i < list.items.length; i += batchSize) {
        const batch = list.items.slice(i, i + batchSize);
        const batchPromises = batch.map(async (item) => {
            const sanitizedItem = sanitizeFilename(item);
            const stdoutFile = path.join(resultsDir, `${sanitizedItem}.stdout.txt`);
            const stderrFile = path.join(resultsDir, `${sanitizedItem}.stderr.txt`);
            // Replace $item with the actual item (properly escaped)
            const escapedItem = item.replace(/'/g, "'\\''");
            const finalCommand = command.replace(/\$item/g, `'${escapedItem}'`);
            try {
                const { stdout, stderr } = await execAsync(finalCommand, {
                    timeout: 300000, // 5 minutes timeout
                });
                await fs.writeFile(stdoutFile, stdout);
                await fs.writeFile(stderrFile, stderr);
                return { item, stdoutFile, stderrFile, success: true };
            }
            catch (error) {
                const stderr = error.stderr || error.message;
                await fs.writeFile(stdoutFile, error.stdout || '');
                await fs.writeFile(stderrFile, stderr);
                return { item, stdoutFile, stderrFile, success: false, error: stderr };
            }
        });
        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults.map((r) => JSON.stringify(r)));
    }
    return { results, runId };
}
// Run AI agent across list (simplified version)
async function runAgentAcrossList(listId, agent, prompt, batchSize = 10) {
    const list = lists.get(listId);
    if (!list) {
        throw new Error(`List ${listId} not found`);
    }
    // Check if agent is disabled
    const disabledEnv = `PAR5_DISABLE_${agent.toUpperCase()}`;
    if (process.env[disabledEnv]) {
        throw new Error(`${agent} agent is disabled`);
    }
    const runId = generateId();
    const resultsDir = path.join(process.env.TMPDIR || '/tmp', 'par5-mcp-results', runId);
    await fs.mkdir(resultsDir, { recursive: true });
    const results = [];
    // Agent CLI commands
    const agentCommands = {
        claude: 'claude --dangerously-skip-permissions',
        gemini: 'gemini --yolo',
        codex: 'codex --dangerously-bypass-approvals-and-sandbox',
    };
    const baseCommand = agentCommands[agent];
    const extraArgs = process.env[`PAR5_${agent.toUpperCase()}_ARGS`] || '';
    const finalCommand = `${baseCommand} ${extraArgs}`;
    // Process in batches
    for (let i = 0; i < list.items.length; i += batchSize) {
        const batch = list.items.slice(i, i + batchSize);
        const batchPromises = batch.map(async (item) => {
            const sanitizedItem = sanitizeFilename(item);
            const stdoutFile = path.join(resultsDir, `${sanitizedItem}.stdout.txt`);
            const stderrFile = path.join(resultsDir, `${sanitizedItem}.stderr.txt`);
            // Replace {{item}} with the actual item
            const finalPrompt = prompt.replace(/\{\{item\}\}/g, item);
            try {
                const { stdout, stderr } = await execAsync(`echo "${finalPrompt}" | ${finalCommand}`, { timeout: 300000 } // 5 minutes timeout
                );
                await fs.writeFile(stdoutFile, stdout);
                await fs.writeFile(stderrFile, stderr);
                return { item, stdoutFile, stderrFile, success: true };
            }
            catch (error) {
                const stderr = error.stderr || error.message;
                await fs.writeFile(stdoutFile, error.stdout || '');
                await fs.writeFile(stderrFile, stderr);
                return { item, stdoutFile, stderrFile, success: false, error: stderr };
            }
        });
        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults.map((r) => JSON.stringify(r)));
    }
    return { results, runId };
}
// Create server
const server = new Server({
    name: 'par5-mcp',
    version: '1.0.0',
}, {
    capabilities: {
        tools: {},
    },
});
// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
        tools: [
            {
                name: 'create_list',
                description: 'Create a named list of items for parallel processing',
                inputSchema: {
                    type: 'object',
                    properties: {
                        items: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'Array of items to store in the list',
                        },
                    },
                    required: ['items'],
                },
            },
            {
                name: 'get_list',
                description: 'Retrieve the items in an existing list by its ID',
                inputSchema: {
                    type: 'object',
                    properties: {
                        list_id: {
                            type: 'string',
                            description: 'The list ID returned by create_list',
                        },
                    },
                    required: ['list_id'],
                },
            },
            {
                name: 'update_list',
                description: 'Update an existing list by replacing its items with a new array',
                inputSchema: {
                    type: 'object',
                    properties: {
                        list_id: {
                            type: 'string',
                            description: 'The list ID to update',
                        },
                        items: {
                            type: 'array',
                            items: { type: 'string' },
                            description: 'The new array of items',
                        },
                    },
                    required: ['list_id', 'items'],
                },
            },
            {
                name: 'delete_list',
                description: 'Delete an existing list by its ID',
                inputSchema: {
                    type: 'object',
                    properties: {
                        list_id: {
                            type: 'string',
                            description: 'The list ID to delete',
                        },
                    },
                    required: ['list_id'],
                },
            },
            {
                name: 'list_lists',
                description: 'List all existing lists and their item counts',
                inputSchema: {
                    type: 'object',
                    properties: {},
                },
            },
            {
                name: 'run_shell_across_list',
                description: 'Execute a shell command for each item in a list with batched parallelism',
                inputSchema: {
                    type: 'object',
                    properties: {
                        list_id: {
                            type: 'string',
                            description: 'The list ID to iterate over',
                        },
                        command: {
                            type: 'string',
                            description: 'Shell command with $item placeholder (will be replaced and escaped)',
                        },
                        batch_size: {
                            type: 'number',
                            description: 'Number of parallel processes per batch (default: 10)',
                            default: 10,
                        },
                    },
                    required: ['list_id', 'command'],
                },
            },
            {
                name: 'run_agent_across_list',
                description: 'Spawn an AI coding agent for each item in a list with batched parallelism',
                inputSchema: {
                    type: 'object',
                    properties: {
                        list_id: {
                            type: 'string',
                            description: 'The list ID to iterate over',
                        },
                        agent: {
                            type: 'string',
                            enum: ['claude', 'gemini', 'codex'],
                            description: 'The AI agent to use',
                        },
                        prompt: {
                            type: 'string',
                            description: 'Prompt with {{item}} placeholder',
                        },
                        batch_size: {
                            type: 'number',
                            description: 'Number of parallel processes per batch (default: 10)',
                            default: 10,
                        },
                    },
                    required: ['list_id', 'agent', 'prompt'],
                },
            },
        ],
    };
});
// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        switch (name) {
            case 'create_list': {
                const { items } = args;
                const listId = await createList(items);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ list_id: listId }, null, 2),
                        },
                    ],
                };
            }
            case 'get_list': {
                const { list_id } = args;
                const items = await getList(list_id);
                if (items === null) {
                    throw new Error(`List ${list_id} not found`);
                }
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ list_id, items }, null, 2),
                        },
                    ],
                };
            }
            case 'update_list': {
                const { list_id, items } = args;
                const success = await updateList(list_id, items);
                if (!success) {
                    throw new Error(`List ${list_id} not found`);
                }
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ list_id, items, updated: true }, null, 2),
                        },
                    ],
                };
            }
            case 'delete_list': {
                const { list_id } = args;
                const success = await deleteList(list_id);
                if (!success) {
                    throw new Error(`List ${list_id} not found`);
                }
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ list_id, deleted: true }, null, 2),
                        },
                    ],
                };
            }
            case 'list_lists': {
                const allLists = await listLists();
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ lists: allLists }, null, 2),
                        },
                    ],
                };
            }
            case 'run_shell_across_list': {
                const { list_id, command, batch_size } = args;
                const { results, runId } = await runShellAcrossList(list_id, command, batch_size || 10);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ run_id: runId, results }, null, 2),
                        },
                    ],
                };
            }
            case 'run_agent_across_list': {
                const { list_id, agent, prompt, batch_size } = args;
                const { results, runId } = await runAgentAcrossList(list_id, agent, prompt, batch_size || 10);
                return {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ run_id: runId, results }, null, 2),
                        },
                    ],
                };
            }
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    }
    catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
            content: [
                {
                    type: 'text',
                    text: JSON.stringify({ error: errorMessage }, null, 2),
                },
            ],
            isError: true,
        };
    }
});
// Start server
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('Par5 MCP Server running on stdio');
}
main().catch((error) => {
    console.error('Fatal error in main():', error);
    process.exit(1);
});
