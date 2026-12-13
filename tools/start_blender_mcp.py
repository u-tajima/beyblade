import bpy


def _start_mcp_server():
    try:
        bpy.ops.blendermcp.start_server()
        print("BlenderMCP server started automatically.")
    except Exception as exc:
        print(f"Failed to auto-start BlenderMCP server: {exc}")
    return None


bpy.app.timers.register(_start_mcp_server, first_interval=1.5)
