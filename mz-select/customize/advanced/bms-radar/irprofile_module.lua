local parts = {}

local SELF_DIR = nil
do
	if debug and debug.getinfo then
		local ok_i, info = pcall(debug.getinfo, 1, "S")
		if ok_i and info and type(info.source) == "string" and string.sub(info.source, 1, 1) == "@" then
			local src = string.sub(info.source, 2)
			local d = string.match(src, "^(.*)[/\\][^/\\]+$")
			if d and d ~= "" then SELF_DIR = d end
		end
	end
end

local PROPERTY_NAME_IRPROF = "IRプロフィール表示"
local OP_IRPROF_RIANIR     = get_property_op()
local OP_IRPROF_BOKUTACHI  = get_property_op()
local OP_IRPROF_BMSIR      = get_property_op()
local OP_IRPROF_BMSIR_ST   = get_property_op()
local OP_IRPROF_BMSIR_SL   = get_property_op()
local OP_IRPROF_OFF        = get_property_op()

local PROPERTY_NAME_IRICON = "IRプロフィールアイコン"
local OP_IRICON_ON         = get_property_op()
local OP_IRICON_OFF        = get_property_op()

parts.property = {
	{name = PROPERTY_NAME_IRPROF, item = {
		{name = "rianIR",       op = OP_IRPROF_RIANIR},
		{name = "Bokutachi IR", op = OP_IRPROF_BOKUTACHI},
		{name = "BMS-IR (★)",   op = OP_IRPROF_BMSIR},
		{name = "BMS-IR (st)",  op = OP_IRPROF_BMSIR_ST},
		{name = "BMS-IR (sl)",  op = OP_IRPROF_BMSIR_SL},
		{name = "非表示",        op = OP_IRPROF_OFF},
	}, def = "rianIR"},
	{name = PROPERTY_NAME_IRICON, item = {
		{name = "ON",  op = OP_IRICON_ON},
		{name = "OFF", op = OP_IRICON_OFF},
	}, def = "ON"},
}

parts.filepath = {
	{name = "IRプロフィールアイコン画像", path = "customize/ir_icon/*"},
}

local function load()
	local sel_opt = skin_config and skin_config.option and skin_config.option[PROPERTY_NAME_IRPROF]
	if sel_opt == OP_IRPROF_OFF then
		return parts
	end

	local source_key = "rianir"
	local default_ir_name = "rianIR"
	if sel_opt == OP_IRPROF_BOKUTACHI then
		source_key = "bokutachi"
		default_ir_name = "Bokutachi IR"
	elseif sel_opt == OP_IRPROF_BMSIR then
		source_key = "bmsir"
		default_ir_name = "BMS-IR (★)"
	elseif sel_opt == OP_IRPROF_BMSIR_ST then
		source_key = "bmsir_st"
		default_ir_name = "BMS-IR (st)"
	elseif sel_opt == OP_IRPROF_BMSIR_SL then
		source_key = "bmsir_sl"
		default_ir_name = "BMS-IR (sl)"
	end

	local function collect_candidates(filename)
		local list = {}
		local seen = {}
		local function add_cand(p)
			if type(p) ~= "string" or p == "" then return end
			if not seen[p] then
				seen[p] = true
				table.insert(list, p)
			end
			local norm = string.gsub(p, "\\", "/")
			local r1 = string.match(norm, "/(skins?/[^/]+/.*)$")
			if r1 and not seen[r1] then seen[r1] = true; table.insert(list, r1) end
			local r2 = string.match(norm, "/(customize/advanced/.*)$")
			if r2 and not seen[r2] then seen[r2] = true; table.insert(list, r2) end
		end
		local rel_data = "customize/advanced/bms-radar/data/" .. filename
		if SELF_DIR and SELF_DIR ~= "" then
			add_cand(SELF_DIR .. "/data/" .. filename)
		end
		if skin_config and skin_config.get_path then
			local pd = skin_config.get_path(rel_data)
			if pd and pd ~= "" then add_cand(pd) end
			local pr = skin_config.get_path(filename)
			if pr and pr ~= "" then add_cand(pr) end
		end
		if ADVANCED_PATH and ADVANCED_PATH ~= "" then
			add_cand(ADVANCED_PATH .. "/bms-radar/data/" .. filename)
		end
		add_cand("skin/m_select/" .. rel_data)
		add_cand("skin/m-select/" .. rel_data)
		add_cand("skin/mz-select/" .. rel_data)
		add_cand("skins/mz-select/" .. rel_data)
		add_cand("skins/m_select/" .. rel_data)
		add_cand("skins/m-select/" .. rel_data)
		add_cand(rel_data)
		add_cand("skin/m_select/" .. filename)
		add_cand("skin/m-select/" .. filename)
		add_cand("skin/mz-select/" .. filename)
		add_cand(filename)
		return list
	end

	local profile_db = nil
	for _, p in ipairs(collect_candidates("ir_profile.lua")) do
		local fh = io.open(p, "r")
		if fh then
			fh:close()
			local ok, db = pcall(dofile, p)
			if ok and type(db) == "table" then
				profile_db = db
				break
			end
		end
		if luajava then
			local ok_j, db = pcall(function()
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
			if ok_j and type(db) == "table" then
				profile_db = db
				break
			end
		end
	end

	local entry = (profile_db and type(profile_db[source_key]) == "table") and profile_db[source_key] or {}
	local ir_name = (type(entry.ir_name) == "string" and entry.ir_name ~= "") and entry.ir_name or default_ir_name
	local static_user = (type(entry.user_name) == "string") and entry.user_name or ""
	local rec_text = (type(entry.recommend) == "string" and entry.recommend ~= "") and entry.recommend or "---"
	local dan_text = (type(entry.dan) == "string" and entry.dan ~= "") and entry.dan or "---"

	local show_icon = (skin_config and skin_config.option and skin_config.option[PROPERTY_NAME_IRICON]) ~= OP_IRICON_OFF

	local pos = {x = 12, y = 326, w = 304, h = 130}
	local FONT_BOLD = "font-default-commonparts-mgenplus-1c-bold"

	parts.source = {
		{id = "src-bms-radar-irprofile-bg",   path = "customize/advanced/bms-radar/assets/irprofile_bg.png"},
		{id = "src-bms-radar-irprofile-icon", path = "customize/ir_icon/*"},
	}

	parts.image = {
		{id = "bms_radar_irprofile_bg",   src = "src-bms-radar-irprofile-bg",   x = 0, y = 0, w = -1, h = -1},
		{id = "bms_radar_irprofile_icon", src = "src-bms-radar-irprofile-icon", x = 0, y = 0, w = -1, h = -1},
	}

	parts.text = {
		{id = "bms_radar_irprofile_ir_name", font = FONT_BOLD, size = 13, align = 0, overflow = 1, value = function()
			return ir_name
		end},
		{id = "bms_radar_irprofile_user_name", font = FONT_BOLD, size = 22, align = 0, overflow = 1, value = function()
			if static_user ~= "" then return static_user end
			if main_state and main_state.text then
				local p = main_state.text(2)
				if p and p ~= "" then return p end
			end
			return "---"
		end},
		{id = "bms_radar_irprofile_rec_lbl", font = FONT_BOLD, size = 13, align = 0, constantText = "REC"},
		{id = "bms_radar_irprofile_rec_val", font = FONT_BOLD, size = 26, align = 0, overflow = 1, value = function()
			return rec_text
		end},
		{id = "bms_radar_irprofile_dan_lbl", font = FONT_BOLD, size = 13, align = 0, constantText = "DAN"},
		{id = "bms_radar_irprofile_dan_val", font = FONT_BOLD, size = 18, align = 0, overflow = 1, value = function()
			return dan_text
		end},
	}

	parts.destination = {
		{id = "bms_radar_irprofile_bg", dst = {{x = pos.x, y = pos.y, w = pos.w, h = pos.h}}},
	}

	local OUTLINE_8 = {
		{dx = -1, dy = -1}, {dx = 0, dy = -1}, {dx = 1, dy = -1},
		{dx = -1, dy = 0},                     {dx = 1, dy = 0},
		{dx = -1, dy = 1},  {dx = 0, dy = 1},  {dx = 1, dy = 1},
	}

	local function add_outlined_text(id, rx, ry, rw, rh, r, g, b)
		for _, off in ipairs(OUTLINE_8) do
			table.insert(parts.destination, {
				id = id,
				dst = {{x = pos.x + rx + off.dx, y = pos.y + ry + off.dy, w = rw, h = rh, r = 0, g = 0, b = 0, a = 240}},
			})
		end
		table.insert(parts.destination, {
			id = id,
			dst = {{x = pos.x + rx, y = pos.y + ry, w = rw, h = rh, r = r, g = g, b = b}},
		})
	end

	-- Square profile icon on the right side (86x86 inside body area below header)
	if show_icon then
		table.insert(parts.destination, {
			id = "bms_radar_irprofile_icon",
			stretch = 1,
			filter = 1,
			dst = {{x = pos.x + 210, y = pos.y + 11, w = 86, h = 86}},
		})
	end

	local name_w = show_icon and 186 or 276
	local val_w  = show_icon and 144 or 230

	add_outlined_text("bms_radar_irprofile_ir_name",   16, 106, 276,   15, 180, 235, 255)
	add_outlined_text("bms_radar_irprofile_user_name", 16,  75, name_w, 24, 255, 255, 255)
	add_outlined_text("bms_radar_irprofile_rec_lbl",   16,  45,  38,   15, 165, 210, 255)
	add_outlined_text("bms_radar_irprofile_rec_val",   58,  39, val_w, 28, 255, 232, 110)
	add_outlined_text("bms_radar_irprofile_dan_lbl",   16,  14,  38,   15, 165, 210, 255)
	add_outlined_text("bms_radar_irprofile_dan_val",   58,  11, val_w, 20, 170, 245, 210)

	return parts
end

return {
	parts = parts,
	load = load,
}
