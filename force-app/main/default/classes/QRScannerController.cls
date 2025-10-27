public with sharing class QRScannerController {
    @AuraEnabled(cacheable=true)
    public static Product2 getProductById(String identifier) {
        if (String.isBlank(identifier)) return null;
        try {
            // Try by Id
	system.debug('identifier '+identifier);
            List<Product2> results = [SELECT Id, Name, ProductCode /* add fields needed */
                                      FROM Product2 WHERE Id = :identifier LIMIT 1];
            if (!results.isEmpty()) return results[0];

            // Try by ProductCode (scanner may return code instead of Id)
            results = [SELECT Id, Name, ProductCode /* add fields needed */
                       FROM Product2 WHERE ProductCode = :identifier LIMIT 1];
            if (!results.isEmpty()) return results[0];

            return null;
        } catch (Exception ex) {
            // avoid surfacing internal exceptions to public callers
            System.debug('QRScannerController.getProductById error: ' + ex);
            return null;
        }
    }
}