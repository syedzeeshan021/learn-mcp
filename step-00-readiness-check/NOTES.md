# Step 00: Readiness Check — Notes

## 1. Tool Versions

The following tools are installed and responding correctly on my Windows 11 PC.

| Tool | Installed Version | Status |
|---|---|---|
| Node.js | v26.9.0 | Version detected |
| npm | 12.2.3 | Working |
| Git | 2.55.0.windows.3 | Working |
| Wrangler (`npx wrangler`) | 4.172.1 | Working |

**Node.js compatibility note:** My installed version, v26.9.0, is numerically newer than the stated minimum of 24.22.1. However, the bootcamp specifies Node.js 24 LTS. I will verify compatibility with the bootcamp before proceeding further.

## 2. Results of the Seven Readiness Checks

| Check | Passed? | What I read / evidence |
|---|---|---|
| 1. Git and GitHub | Yes | Successfully completed the practical exercise: forked and cloned the repository, reviewed the changes in GitHub Desktop, committed the changes, created a tag, and pushed them to my GitHub fork. |
| 2. The terminal | Yes, with a compatibility note | Successfully checked Node.js, npm, Git and Wrangler versions. All four commands returned version information. My Node.js version is v26.9.0; I still need to verify compatibility with the specified Node 24 LTS requirement. |
| 3. Reading TypeScript | Yes | Successfully completed the test. I can understand a basic TypeScript function, identify its input and return types, and explain its validation and error-handling behaviour. |
| 4. HTTP, JSON and APIs | Yes | Successfully completed the test. I can identify the main parts of an HTTP response, understand JSON data, and recognise common HTTP status codes. |
| 5. SQL basics | Yes | Successfully completed the test. I can read basic SQL queries using `SELECT`, `WHERE`, `JOIN` and `GROUP BY`, and understand primary and foreign keys. |
| 6. Keeping secrets safe | Yes | Successfully completed the test. I understand how to protect API keys and database credentials, use `.dev.vars` and `.gitignore`, configure production secrets, and rotate an exposed key. |
| 7. Working with Claude in a Claude project | Not yet — OpenCode used instead | I used OpenCode in my local `learn-mcp` folder instead of setting up the required Claude project. I worked with the free models SubQ Savant 1.4 Free |


## 4. Personal Reflection

**What I learned:**

I learned that whenever I start a new project, I should first read the complete `README.md` carefully to understand its purpose, structure, requirements and workflow. I should then follow the instructions step by step rather than rushing into implementation.

This bootcamp is the beginning of my journey towards learning how to build MCP servers for real-world and market-oriented applications. I will use the repository instructions and *The AI Agent Factory* book as my primary learning resources.

**What was hard and how I got past it:**

The main challenge was adapting to the bootcamp's recommended Claude-based workflow because I initially used OpenCode instead of Claude. I explored the available free AI models and used them to work within my local repository. I also learned that an alternative coding tool does not necessarily satisfy every tool-specific requirement of the bootcamp.

I documented this difference honestly and identified the Claude project setup as an outstanding task rather than marking it as completed.

**What I will learn next on my own:**

I will learn how to configure Claude Desktop and Claude Code, create a Claude project, connect my local repository and GitHub fork, understand permissions, and use the bootcamp's built-in skills. I will then revisit readiness check 7 and verify that I can complete the required workflow.

I will also verify the recommended Node.js version before moving to Step 01.

---

**Current readiness summary:** Six checks have been completed, subject to the Node.js compatibility verification. The Claude-specific readiness check and Node.js compatibility confirmation remain outstanding.

**Next milestone:** Complete the remaining setup requirements, update this file with the verified results, and ensure the final `NOTES.md` is committed, tagged `step-00-done`, and pushed to my GitHub fork using GitHub Desktop.
