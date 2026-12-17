-- bms-radar plugin entry point (IR profile module)
-- Notes radar (10軸レーダー / 10軸バー) is dispatched from default_chart/parts.lua
-- Add "bms-radar/parts.lua" to customize/advanced/enable.txt to enable IR profile display.

local function resolve_module_path(filename)
	local candidates = {}
	local rel = "customize/advanced/bms-radar/" .. filename
	if skin_config and skin_config.get_path then
		local p = skin_config.get_path(rel)
		if p and p ~= "" then table.insert(candidates, p) end
	end
	if ADVANCED_PATH and ADVANCED_PATH ~= "" then
		table.insert(candidates, ADVANCED_PATH .. "/bms-radar/" .. filename)
	end
	table.insert(candidates, "skin/m_select/" .. rel)
	table.insert(candidates, "skin/mz-select/" .. rel)
	table.insert(candidates, rel)
	for _, p in ipairs(candidates) do
		local fh = io.open(p, "r")
		if fh then
			fh:close()
			return p
		end
	end
	return candidates[1]
end

return dofile(resolve_module_path("irprofile_module.lua"))
