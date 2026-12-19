-- bms-radar plugin entry point (IR profile module)
-- Notes radar (10軸レーダー / 10軸バー) is dispatched from default_chart/parts.lua
-- Add "bms-radar/parts.lua" to customize/advanced/enable.txt to enable IR profile display.

local function load_sibling_module(filename)
	local candidates = {}
	local seen = {}
	local function add_cand(p)
		if type(p) ~= "string" or p == "" then return end
		if not seen[p] then
			seen[p] = true
			table.insert(candidates, p)
		end
		local norm = string.gsub(p, "\\", "/")
		local r1 = string.match(norm, "/(skins?/[^/]+/.*)$")
		if r1 and not seen[r1] then seen[r1] = true; table.insert(candidates, r1) end
		local r2 = string.match(norm, "/(customize/advanced/.*)$")
		if r2 and not seen[r2] then seen[r2] = true; table.insert(candidates, r2) end
	end
	if debug and debug.getinfo then
		local ok_i, info = pcall(debug.getinfo, 1, "S")
		if ok_i and info and type(info.source) == "string" and string.sub(info.source, 1, 1) == "@" then
			local src = string.sub(info.source, 2)
			local d = string.match(src, "^(.*)[/\\][^/\\]+$")
			if d and d ~= "" then add_cand(d .. "/" .. filename) end
		end
	end
	local rel = "customize/advanced/bms-radar/" .. filename
	if skin_config and skin_config.get_path then
		local p = skin_config.get_path(rel)
		if p and p ~= "" then add_cand(p) end
	end
	if ADVANCED_PATH and ADVANCED_PATH ~= "" then
		add_cand(ADVANCED_PATH .. "/bms-radar/" .. filename)
	end
	add_cand("skin/m_select/" .. rel)
	add_cand("skin/m-select/" .. rel)
	add_cand("skin/mz-select/" .. rel)
	add_cand("skins/mz-select/" .. rel)
	add_cand("skins/m_select/" .. rel)
	add_cand("skins/m-select/" .. rel)
	add_cand(rel)
	for _, p in ipairs(candidates) do
		local fh = io.open(p, "r")
		if fh then
			fh:close()
			local ok, mod = pcall(dofile, p)
			if ok and mod ~= nil then return mod end
		end
		if luajava then
			local ok_j, mod = pcall(function()
				local JFile = luajava.bindClass("java.io.File")
				local f = luajava.new(JFile, p)
				if not f or not f:exists() or not f:isFile() then return nil end
				local JFiles = luajava.bindClass("java.nio.file.Files")
				local JCharsets = luajava.bindClass("java.nio.charset.StandardCharsets")
				local JString = luajava.bindClass("java.lang.String")
				local bytes = JFiles:readAllBytes(f:toPath())
				local src = tostring(luajava.new(JString, bytes, JCharsets.UTF_8))
				local loader = loadstring or load
				local chunk = loader and loader(src, "@" .. p) or nil
				if chunk then return chunk() end
				return nil
			end)
			if ok_j and mod ~= nil then return mod end
		end
	end
	return dofile(candidates[1])
end

return load_sibling_module("irprofile_module.lua")
