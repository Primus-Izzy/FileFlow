/**
 * FileFlow - Google Drive File Management from Google Sheets
 * Organize, manage, and automate your Google Drive files directly from spreadsheets
 */

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createAddonMenu()
    .addItem('Open File Manager', 'showSidebar')
    .addSeparator()
    .addItem('List Files', 'quickListFiles')
    .addItem('Create Folders', 'quickCreateFolders')
    .addSeparator()
    .addItem('About FileFlow', 'showAbout')
    .addToUi();
}

function showSidebar() {
  const html = HtmlService.createHtmlOutputFromFile('Sidebar')
    .setTitle('FileFlow - File Manager')
    .setWidth(400);
  SpreadsheetApp.getUi().showSidebar(html);
}

function showAbout() {
  const ui = SpreadsheetApp.getUi();
  ui.alert('FileFlow',
    'FileFlow v1.0\n\n' +
    'Google Drive file management tool for Google Sheets.\n\n' +
    'Features:\n' +
    '• List and analyze Drive files\n' +
    '• Bulk file operations\n' +
    '• Automated file organization\n' +
    '• Folder management\n' +
    '• File metadata extraction\n\n' +
    'Author: Isreal Oyarinde',
    ui.ButtonSet.OK);
}

/**
 * Lists files from a specified folder
 */
function listFiles(config = {}) {
  try {
    const folderId = config.folderId || 'root';
    const includeSubfolders = config.includeSubfolders !== false;
    const fileTypes = config.fileTypes || [];
    const maxFiles = config.maxFiles || 1000;
    
    let folder;
    try {
      folder = folderId === 'root' ? DriveApp.getRootFolder() : DriveApp.getFolderById(folderId);
    } catch (error) {
      return { success: false, error: 'Invalid folder ID or insufficient permissions.' };
    }
    
    const files = [];
    collectFiles(folder, files, fileTypes, includeSubfolders, maxFiles);
    
    return {
      success: true,
      files: files,
      totalCount: files.length,
      folderName: folder.getName()
    };
    
  } catch (error) {
    console.error('Error listing files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Recursively collects files from folders
 */
function collectFiles(folder, files, fileTypes, includeSubfolders, maxFiles) {
  if (files.length >= maxFiles) return;
  
  // Get files from current folder
  const folderFiles = folder.getFiles();
  
  while (folderFiles.hasNext() && files.length < maxFiles) {
    const file = folderFiles.next();
    
    // getMimeType() reads metadata; getBlob() would download the whole file.
    const mimeType = file.getMimeType();

    // Check file type filter
    if (fileTypes.length > 0) {
      const extension = file.getName().split('.').pop().toLowerCase();

      if (!fileTypes.some(type =>
        mimeType.includes(type) || extension === type.toLowerCase()
      )) {
        continue;
      }
    }

    files.push({
      id: file.getId(),
      name: file.getName(),
      url: file.getUrl(),
      mimeType: mimeType,
      size: file.getSize(),
      lastUpdated: file.getLastUpdated(),
      owner: file.getOwner() ? file.getOwner().getEmail() : 'Unknown',
      parentFolder: folder.getName(),
      parentFolderId: folder.getId(),
      isFolder: false
    });
  }
  
  // Get subfolders if requested
  if (includeSubfolders) {
    const subfolders = folder.getFolders();
    
    while (subfolders.hasNext() && files.length < maxFiles) {
      const subfolder = subfolders.next();
      
      // Add folder itself
      files.push({
        id: subfolder.getId(),
        name: subfolder.getName(),
        url: subfolder.getUrl(),
        mimeType: 'application/vnd.google-apps.folder',
        size: 0,
        lastUpdated: subfolder.getLastUpdated(),
        owner: subfolder.getOwner() ? subfolder.getOwner().getEmail() : 'Unknown',
        parentFolder: folder.getName(),
        parentFolderId: folder.getId(),
        isFolder: true
      });
      
      // Recursively collect from subfolder
      collectFiles(subfolder, files, fileTypes, includeSubfolders, maxFiles);
    }
  }
}

/**
 * Writes file list to sheet
 */
function writeFilesToSheet(files, config = {}) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    
    if (files.length === 0) {
      return { success: false, error: 'No files to write.' };
    }
    
    // Clear sheet if requested
    if (config.clearSheet) {
      sheet.clear();
    }
    
    // Headers
    const headers = [
      'File Name', 'File ID', 'URL', 'Type', 'Size (bytes)', 
      'Last Updated', 'Owner', 'Parent Folder', 'Parent ID', 'Is Folder'
    ];
    
    // Prepare data
    const data = [headers].concat(
      files.map(file => [
        file.name,
        file.id,
        file.url,
        file.mimeType,
        file.size,
        file.lastUpdated,
        file.owner,
        file.parentFolder,
        file.parentFolderId,
        file.isFolder
      ])
    );
    
    // Write to sheet
    const startRow = config.startRow || 1;
    const range = sheet.getRange(startRow, 1, data.length, headers.length);
    range.setValues(data);
    
    // Format headers
    const headerRange = sheet.getRange(startRow, 1, 1, headers.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#4285f4');
    headerRange.setFontColor('white');
    
    // Auto-resize columns
    sheet.autoResizeColumns(1, headers.length);
    
    return { success: true, rowsWritten: data.length };
    
  } catch (error) {
    console.error('Error writing files to sheet:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Moves files based on sheet data
 */
function moveFiles(config) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const dataRange = sheet.getDataRange();
    const values = dataRange.getValues();
    
    if (values.length <= 1) {
      return { success: false, error: 'No data found in sheet.' };
    }
    
    const headers = values[0];
    const fileIdCol = headers.indexOf(config.fileIdColumn || 'File ID');
    const targetFolderCol = headers.indexOf(config.targetFolderColumn || 'Target Folder');
    
    if (fileIdCol === -1 || targetFolderCol === -1) {
      return { success: false, error: 'Required columns not found.' };
    }
    
    let moved = 0;
    let errors = [];
    
    for (let i = 1; i < values.length; i++) {
      const fileId = values[i][fileIdCol];
      const targetFolderId = values[i][targetFolderCol];
      
      if (!fileId || !targetFolderId) continue;
      
      try {
        const file = DriveApp.getFileById(fileId);
        const targetFolder = DriveApp.getFolderById(targetFolderId);

        // moveTo() replaces the deprecated removeFile/addFile pair and moves
        // the file out of all of its current parents in one call.
        file.moveTo(targetFolder);
        moved++;

      } catch (error) {
        errors.push(`Row ${i + 1}: ${error.toString()}`);
      }
    }
    
    return { success: true, moved: moved, errors: errors };
    
  } catch (error) {
    console.error('Error moving files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Copies files based on sheet data
 */
function copyFiles(config) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const dataRange = sheet.getDataRange();
    const values = dataRange.getValues();
    
    if (values.length <= 1) {
      return { success: false, error: 'No data found in sheet.' };
    }
    
    const headers = values[0];
    const fileIdCol = headers.indexOf(config.fileIdColumn || 'File ID');
    const targetFolderCol = headers.indexOf(config.targetFolderColumn || 'Target Folder');
    const newNameCol = headers.indexOf(config.newNameColumn || 'New Name');
    
    if (fileIdCol === -1 || targetFolderCol === -1) {
      return { success: false, error: 'Required columns not found.' };
    }
    
    let copied = 0;
    let errors = [];
    
    for (let i = 1; i < values.length; i++) {
      const fileId = values[i][fileIdCol];
      const targetFolderId = values[i][targetFolderCol];
      const newName = values[i][newNameCol];
      
      if (!fileId || !targetFolderId) continue;
      
      try {
        const file = DriveApp.getFileById(fileId);
        const targetFolder = DriveApp.getFolderById(targetFolderId);

        // makeCopy(name, destination) creates the copy directly in the target
        // folder. The previous version copied beside the original and then
        // gated the fix on an unrelated root-folder check, so copies landed in
        // the wrong place.
        file.makeCopy(newName || file.getName(), targetFolder);

        copied++;

      } catch (error) {
        errors.push(`Row ${i + 1}: ${error.toString()}`);
      }
    }
    
    return { success: true, copied: copied, errors: errors };
    
  } catch (error) {
    console.error('Error copying files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Renames files based on sheet data
 */
function renameFiles(config) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const dataRange = sheet.getDataRange();
    const values = dataRange.getValues();
    
    if (values.length <= 1) {
      return { success: false, error: 'No data found in sheet.' };
    }
    
    const headers = values[0];
    const fileIdCol = headers.indexOf(config.fileIdColumn || 'File ID');
    const newNameCol = headers.indexOf(config.newNameColumn || 'New Name');
    
    if (fileIdCol === -1 || newNameCol === -1) {
      return { success: false, error: 'Required columns not found.' };
    }
    
    let renamed = 0;
    let errors = [];
    
    for (let i = 1; i < values.length; i++) {
      const fileId = values[i][fileIdCol];
      const newName = values[i][newNameCol];
      
      if (!fileId || !newName) continue;
      
      try {
        const file = DriveApp.getFileById(fileId);
        file.setName(newName);
        renamed++;
        
      } catch (error) {
        errors.push(`Row ${i + 1}: ${error.toString()}`);
      }
    }
    
    return { success: true, renamed: renamed, errors: errors };
    
  } catch (error) {
    console.error('Error renaming files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Deletes files based on sheet data
 */
function deleteFiles(config) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const dataRange = sheet.getDataRange();
    const values = dataRange.getValues();
    
    if (values.length <= 1) {
      return { success: false, error: 'No data found in sheet.' };
    }
    
    const headers = values[0];
    const fileIdCol = headers.indexOf(config.fileIdColumn || 'File ID');
    const confirmCol = headers.indexOf(config.confirmColumn || 'Delete Confirm');
    
    if (fileIdCol === -1) {
      return { success: false, error: 'File ID column not found.' };
    }
    
    let deleted = 0;
    let errors = [];
    
    for (let i = 1; i < values.length; i++) {
      const fileId = values[i][fileIdCol];
      const confirmValue = values[i][confirmCol];
      
      // Safety check - only delete if explicitly confirmed
      if (!fileId || confirmValue !== 'DELETE') continue;
      
      try {
        const file = DriveApp.getFileById(fileId);
        file.setTrashed(true);
        deleted++;
        
      } catch (error) {
        errors.push(`Row ${i + 1}: ${error.toString()}`);
      }
    }
    
    return { success: true, deleted: deleted, errors: errors };
    
  } catch (error) {
    console.error('Error deleting files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Creates folders based on sheet data
 */
function createFolders(config) {
  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const dataRange = sheet.getDataRange();
    const values = dataRange.getValues();
    
    if (values.length <= 1) {
      return { success: false, error: 'No data found in sheet.' };
    }
    
    const headers = values[0];
    const folderNameCol = headers.indexOf(config.folderNameColumn || 'Folder Name');
    const parentFolderCol = headers.indexOf(config.parentFolderColumn || 'Parent Folder');
    
    if (folderNameCol === -1) {
      return { success: false, error: 'Folder Name column not found.' };
    }
    
    let created = 0;
    let errors = [];
    
    for (let i = 1; i < values.length; i++) {
      const folderName = values[i][folderNameCol];
      const parentFolderId = values[i][parentFolderCol];
      
      if (!folderName) continue;
      
      try {
        let parentFolder;
        if (parentFolderId) {
          parentFolder = DriveApp.getFolderById(parentFolderId);
        } else {
          parentFolder = DriveApp.getRootFolder();
        }
        
        // Check if folder already exists
        const existingFolders = parentFolder.getFoldersByName(folderName);
        if (existingFolders.hasNext()) {
          errors.push(`Row ${i + 1}: Folder "${folderName}" already exists`);
          continue;
        }
        
        const newFolder = parentFolder.createFolder(folderName);
        created++;
        
        // Update sheet with new folder ID
        if (headers.indexOf('New Folder ID') !== -1) {
          const folderIdCol = headers.indexOf('New Folder ID');
          sheet.getRange(i + 1, folderIdCol + 1).setValue(newFolder.getId());
        }
        
      } catch (error) {
        errors.push(`Row ${i + 1}: ${error.toString()}`);
      }
    }
    
    return { success: true, created: created, errors: errors };
    
  } catch (error) {
    console.error('Error creating folders:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Gets folder tree structure
 */
function getFolderTree(folderId = 'root', maxDepth = 3) {
  try {
    const folder = folderId === 'root' ? DriveApp.getRootFolder() : DriveApp.getFolderById(folderId);
    const tree = buildFolderTree(folder, 0, maxDepth);
    
    return { success: true, tree: tree };
    
  } catch (error) {
    console.error('Error getting folder tree:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Recursively builds folder tree
 */
function buildFolderTree(folder, currentDepth, maxDepth) {
  const node = {
    id: folder.getId(),
    name: folder.getName(),
    url: folder.getUrl(),
    children: []
  };
  
  if (currentDepth < maxDepth) {
    const subfolders = folder.getFolders();
    
    while (subfolders.hasNext()) {
      const subfolder = subfolders.next();
      node.children.push(buildFolderTree(subfolder, currentDepth + 1, maxDepth));
    }
  }
  
  return node;
}

/**
 * Organizes files based on rules
 */
function organizeFiles(rules) {
  try {
    let organized = 0;
    let errors = [];
    
    rules.forEach((rule, index) => {
      try {
        const files = DriveApp.searchFiles(rule.searchQuery);
        const targetFolder = DriveApp.getFolderById(rule.targetFolderId);
        
        while (files.hasNext()) {
          const file = files.next();
          
          // Move file to target folder (moveTo replaces the deprecated
          // removeFile/addFile pair).
          file.moveTo(targetFolder);

          organized++;
        }
        
      } catch (error) {
        errors.push(`Rule ${index + 1}: ${error.toString()}`);
      }
    });
    
    return { success: true, organized: organized, errors: errors };
    
  } catch (error) {
    console.error('Error organizing files:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Gets file statistics
 */
function getFileStatistics(folderId = 'root') {
  try {
    const folder = folderId === 'root' ? DriveApp.getRootFolder() : DriveApp.getFolderById(folderId);
    const stats = analyzeFolder(folder);
    
    return { success: true, statistics: stats };
    
  } catch (error) {
    console.error('Error getting file statistics:', error);
    return { success: false, error: error.toString() };
  }
}

/**
 * Analyzes folder for statistics
 */
function analyzeFolder(folder) {
  const stats = {
    totalFiles: 0,
    totalFolders: 0,
    totalSize: 0,
    fileTypes: {},
    lastUpdated: null
  };
  
  // Analyze files
  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    stats.totalFiles++;
    stats.totalSize += file.getSize();
    
    // Metadata read — getBlob() would download every file in the folder.
    const mimeType = file.getMimeType();
    stats.fileTypes[mimeType] = (stats.fileTypes[mimeType] || 0) + 1;
    
    const lastUpdated = file.getLastUpdated();
    if (!stats.lastUpdated || lastUpdated > stats.lastUpdated) {
      stats.lastUpdated = lastUpdated;
    }
  }
  
  // Count folders
  const folders = folder.getFolders();
  while (folders.hasNext()) {
    folders.next();
    stats.totalFolders++;
  }
  
  return stats;
}

/**
 * Quick menu functions
 */
function quickListFiles() {
  const ui = SpreadsheetApp.getUi();
  const response = ui.prompt('List Files', 
    'Enter folder ID (leave empty for root folder):', ui.ButtonSet.OK_CANCEL);
  
  if (response.getSelectedButton() === ui.Button.OK) {
    const folderId = response.getResponseText().trim() || 'root';
    
    const result = listFiles({ folderId: folderId });
    if (result.success) {
      const writeResult = writeFilesToSheet(result.files, { clearSheet: true });
      if (writeResult.success) {
        ui.alert('Success', `Listed ${result.files.length} files from ${result.folderName}.`, ui.ButtonSet.OK);
      } else {
        ui.alert('Error', 'Failed to write to sheet: ' + writeResult.error, ui.ButtonSet.OK);
      }
    } else {
      ui.alert('Error', result.error, ui.ButtonSet.OK);
    }
  }
}

function quickCreateFolders() {
  const ui = SpreadsheetApp.getUi();
  ui.alert('Create Folders', 
    'Please use the FileFlow sidebar to set up folder creation with proper column mappings.',
    ui.ButtonSet.OK);
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Runs once, the moment the add-on is installed.
 *
 * Without this the menu only appears the next time the file is opened, so a
 * new user installs the add-on, looks at an unchanged spreadsheet, and
 * reasonably concludes it is broken. onOpen builds the same menu, so this
 * simply runs it now.
 */
function onInstall(e) {
  onOpen(e);
}
