#!/usr/bin/env node

/**
 * ESLint Auto-Fix with Claude
 * Runs ESLint, sends errors to Claude, and applies fixes
 */

const Anthropic = require('@anthropic-ai/sdk');
const { ESLint } = require('eslint');
const fs = require('fs').promises;
const path = require('path');

async function runESLint() {
    console.log('🔍 Running ESLint...');

    const eslint = new ESLint();

    try {
        const results = await eslint.lintFiles(['.']);
        return results;
    } catch (error) {
        console.error('❌ Failed to run ESLint:', error.message);
        return [];
    }
}

function filterFixableErrors(eslintResults) {
    /**
     * Filter for files with errors/warnings
     */
    return eslintResults.filter(result =>
        result.errorCount > 0 || result.warningCount > 0
    );
}

async function readFileContent(filePath) {
    /**
     * Read file content safely
     */
    try {
        const content = await fs.readFile(filePath, 'utf-8');
        return content;
    } catch (error) {
        console.error(`⚠️  Could not read ${filePath}:`, error.message);
        return null;
    }
}

function formatESLintErrors(fileResult) {
    /**
     * Format ESLint errors for Claude
     */
    const errors = fileResult.messages.map(message => {
        let errorInfo = `Line ${message.line}:${message.column} - ${message.message}`;
        if (message.ruleId) {
            errorInfo += ` (${message.ruleId})`;
        }
        return errorInfo;
    });

    return errors.join('\n');
}

async function askClaudeToFix(client, filePath, fileContent, errors) {
    /**
     * Ask Claude to fix ESLint errors in a file
     */
    console.log(`🤖 Asking Claude to fix ${filePath}...`);

    const prompt = `I have an ESLint error in this file. Please fix ALL the issues and return ONLY the complete, corrected file content with no explanation, no markdown code blocks, no preamble.

File: ${filePath}

ESLint Errors:
${errors}

Current file content:
${fileContent}

Return ONLY the fixed JavaScript/TypeScript code, nothing else.`;

    try {
        const message = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 8192,
            messages: [{
                role: 'user',
                content: prompt
            }]
        });

        let fixedContent = message.content[0].text.trim();

        // Remove markdown code blocks if Claude added them despite instructions
        if (fixedContent.startsWith('```')) {
            const lines = fixedContent.split('\n');
            // Remove first line (```javascript or similar)
            lines.shift();
            // Remove last line if it's ```
            if (lines[lines.length - 1].trim() === '```') {
                lines.pop();
            }
            fixedContent = lines.join('\n');
        }

        return fixedContent;

    } catch (error) {
        console.error(`❌ Error calling Claude API:`, error.message);
        return null;
    }
}

async function writeFixedFile(filePath, content) {
    /**
     * Write fixed content back to file
     */
    try {
        await fs.writeFile(filePath, content, 'utf-8');
        console.log(`✅ Fixed ${filePath}`);
        return true;
    } catch (error) {
        console.error(`❌ Could not write ${filePath}:`, error.message);
        return false;
    }
}

async function main() {
    // Check for API key
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
        console.error('❌ ANTHROPIC_API_KEY environment variable not set');
        process.exit(1);
    }

    // Initialize Anthropic client
    const client = new Anthropic({
        apiKey: apiKey
    });

    // Run ESLint
    const eslintResults = await runESLint();
    if (!eslintResults || eslintResults.length === 0) {
        console.log('✨ No ESLint results found or ESLint failed');
        process.exit(0);
    }

    // Filter files with issues
    const filesWithIssues = filterFixableErrors(eslintResults);

    if (filesWithIssues.length === 0) {
        console.log('✨ No ESLint errors found!');
        process.exit(0);
    }

    console.log(`\n📋 Found ${filesWithIssues.length} files with ESLint issues`);

    let fixedCount = 0;
    let failedCount = 0;

    // Process each file
    for (const fileResult of filesWithIssues) {
        const filePath = fileResult.filePath;

        // Skip if file is in node_modules
        if (filePath.includes('node_modules')) {
            continue;
        }

        // Read current file content
        const fileContent = await readFileContent(filePath);
        if (!fileContent) {
            failedCount++;
            continue;
        }

        // Skip very large files (>10000 characters)
        if (fileContent.length > 10000) {
            console.log(`⚠️  Skipping ${filePath} (too large)`);
            continue;
        }

        // Format errors
        const errors = formatESLintErrors(fileResult);

        // Ask Claude to fix
        const fixedContent = await askClaudeToFix(client, filePath, fileContent, errors);

        if (fixedContent) {
            // Write fixed file
            if (await writeFixedFile(filePath, fixedContent)) {
                fixedCount++;
            } else {
                failedCount++;
            }
        } else {
            failedCount++;
        }
    }

    console.log('\n' + '='.repeat(50));
    console.log(`✅ Fixed: ${fixedCount} files`);
    if (failedCount > 0) {
        console.log(`❌ Failed: ${failedCount} files`);
    }
    console.log('='.repeat(50));

    // Create summary file for PR body
    const summary = `Claude fixed ${fixedCount} files with ESLint errors.\n` +
        (failedCount > 0 ? `Failed to fix ${failedCount} files.\n` : '');

    await fs.writeFile('claude_fix_summary.txt', summary);
}

// Run the script
main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
});